<template>
  <PrimaryPageShell
    ref="pageShellRef"
    v-model:active-tab="activeTab"
    class="valuable-bases-page"
    :class="{ 'valuable-bases-page--boss-split': isBossProfitSplitMode }"
    :tabs="VALUABLE_BASES_TABS"
  >
    <template #tabs-extra>
      <div class="heading-controls">
        <el-tag type="info" effect="plain" size="small">
          当前区服：{{ serverLabel }}
          <template v-if="authLeague"> · {{ authLeague }}</template>
        </el-tag>
        <el-tag v-if="headerChaosPerDivine > 0" type="warning" effect="plain" size="small" class="mono-num">
          1 D ≈ {{ Math.round(headerChaosPerDivine) }} C
        </el-tag>
        <el-radio-group v-model="priceUnit" size="small">
          <el-radio-button value="auto">智能</el-radio-button>
          <el-radio-button value="divine">按 D</el-radio-button>
          <el-radio-button value="chaos">按 C</el-radio-button>
        </el-radio-group>
      </div>
    </template>

        <div v-if="activeTab !== 'boss-profit' && activeTab !== 'beasts'" class="source-notice__body">
          <span>{{ activeTab === 'bases' ? baseMarketNoticeText : '改造期望基于本服通货汇率估算，实际售价请用「核价」查询。' }}</span>
          <el-button
            v-if="!canMarketCheck"
            link
            type="primary"
            size="small"
            class="source-notice__action"
            @click="goAccountSettings"
          >
            前往账号与赛季设置 →
          </el-button>
        </div>

        <el-alert
          v-if="pageError"
          type="error"
          :title="pageError"
          show-icon
          closable
          @close="pageError = ''"
        />

        <!-- Tab 1：高价底材榜 -->
        <template v-if="activeTab === 'bases'">
            <el-card shadow="never" class="toolbar-card">
              <div class="market-status-row">
                <div class="market-status-row__left">
                  <span class="toolbar-label">poe.ninja 赛季</span>
                  <el-select
                    v-model="selectedNinjaLeague"
                    size="small"
                    class="league-select"
                    placeholder="自动识别赛季"
                    :disabled="loadingMarket"
                    @change="onNinjaLeagueChange"
                  >
                    <el-option
                      v-for="league in ninjaLeagues"
                      :key="league.id"
                      :value="league.id"
                      :label="league.name"
                    />
                  </el-select>
                  <span v-if="marketMeta.updatedAt" class="muted">
                    行情更新：{{ formatTime(marketMeta.updatedAt) }}
                    <template v-if="marketCacheBadge">（{{ marketCacheBadge }}）</template>
                  </span>
                  <el-tag v-if="filteredBaseItems.length" size="small" effect="plain" type="info" class="mono-num">
                    命中 {{ filteredBaseItems.length }} / 共 {{ baseItems.length }} 条
                  </el-tag>
                </div>
                <div class="market-status-row__right">
                  <el-checkbox
                    v-if="!isInternational"
                    v-model="filters.cnRealPriceOnly"
                    size="small"
                  >
                    仅看国服实价<span v-if="cnRealPriceTotalCount > 0" class="mono-num muted"> ({{ cnRealPriceTotalCount }})</span>
                  </el-checkbox>
                  <el-checkbox
                    v-model="filters.hideLowConfidence"
                    size="small"
                    :title="isInternational ? '' : '隐藏国际服挂单 < 5 的参考条目（不影响已命中国服实价的底材）'"
                  >
                    隐藏低样本（挂单 &lt; 5）
                  </el-checkbox>
                  <el-button
                    size="small"
                    type="primary"
                    plain
                    :loading="loadingMarket"
                    :disabled="loadingMarket || refreshCooldown > 0"
                    @click="loadMarket({ force: true })"
                  >
                    {{ marketRefreshButtonLabel }}
                  </el-button>
                </div>
              </div>

              <el-alert
                v-if="marketMeta.warnings.length"
                type="warning"
                :closable="false"
                show-icon
                class="compact-alert"
                :title="marketMeta.warnings.join('；')"
              />

              <!-- 筛选栏 -->
              <div class="filter-bar">
                <el-input
                  v-model="filters.query"
                  size="small"
                  clearable
                  placeholder="搜索中文/英文底材、星团附魔、势力…"
                  class="search-input"
                >
                  <template #prefix><el-icon><Search /></el-icon></template>
                </el-input>

                <div class="filter-group">
                  <span class="filter-group__label">物等</span>
                  <el-radio-group v-model="filters.minItemLevel" size="small">
                    <el-radio-button :value="0">全部</el-radio-button>
                    <el-radio-button :value="82">82+</el-radio-button>
                    <el-radio-button :value="84">84+</el-radio-button>
                    <el-radio-button :value="85">85+</el-radio-button>
                    <el-radio-button :value="86">86+</el-radio-button>
                  </el-radio-group>
                </div>

                <div class="filter-group">
                  <span class="filter-group__label">类别</span>
                  <el-select v-model="filters.category" size="small" class="compact-select">
                    <el-option value="all" label="全部类别" />
                    <el-option value="armour" label="护甲" />
                    <el-option value="weapon" label="武器" />
                    <el-option value="accessory" label="首饰" />
                    <el-option value="cluster" label="星团珠宝" />
                    <el-option value="other" label="其他特殊底材" />
                  </el-select>
                </div>

                <div class="filter-group">
                  <span class="filter-group__label">势力</span>
                  <el-select v-model="filters.influenceMode" size="small" class="compact-select--wide">
                    <el-option value="all" label="全部势力" />
                    <el-option value="none" label="仅无势力（刷图常捡）" />
                    <el-option value="any" label="有势力" />
                    <el-option value="shaper" label="塑界者 (Shaper)" />
                    <el-option value="elder" label="裂界者 (Elder)" />
                    <el-option value="crusader" label="圣战者 (Crusader)" />
                    <el-option value="redeemer" label="救赎者 (Redeemer)" />
                    <el-option value="hunter" label="狩猎者 (Hunter)" />
                    <el-option value="warlord" label="督军 (Warlord)" />
                  </el-select>
                </div>

                <div class="filter-group">
                  <span class="filter-group__label">{{ isInternational ? '最低参考价' : '最低价格' }}</span>
                  <el-select v-model="minPricePreset" size="small" class="compact-select" @change="onMinPricePresetChange">
                    <el-option value="0" label="不限" />
                    <el-option value="10" label="≥ 10 C" />
                    <el-option value="30" label="≥ 30 C" />
                    <el-option value="100" label="≥ 100 C" />
                    <el-option value="1d" :label="`≥ 1 D (${Math.round(minPriceDivineRate)} C)`" />
                    <el-option value="custom" label="自定义 C" />
                  </el-select>
                  <el-input-number
                    v-if="minPricePreset === 'custom'"
                    v-model="filters.minChaos"
                    size="small"
                    :min="0"
                    :step="10"
                    controls-position="right"
                    class="custom-chaos-input"
                  />
                </div>

                <div class="filter-group">
                  <span class="filter-group__label">排序</span>
                  <el-select v-model="filters.sortBy" size="small" class="compact-select">
                    <el-option value="chaosDesc" :label="isInternational ? '参考价降序' : '价格降序'" />
                    <el-option value="ilvlDesc" label="物等降序" />
                    <el-option value="changeDesc" :label="isInternational ? '7日涨幅降序' : '国际服7日涨幅'" />
                    <el-option value="listingDesc" label="挂单数降序" />
                  </el-select>
                </div>
              </div>
            </el-card>

            <!-- 底材榜单表格 -->
            <el-card shadow="never" class="table-card">
              <el-table
                v-loading="loadingMarket"
                :data="pagedBaseItems"
                row-key="id"
                stripe
                size="small"
                class="vb-table"
              >
                <template #empty>
                  <el-empty
                    :image-size="48"
                    :description="marketEmptyState.title"
                    class="table-empty-state"
                    :class="`is-${marketEmptyState.kind}`"
                  >
                    <div v-if="marketEmptyState.description" class="table-empty-state__desc">
                      {{ marketEmptyState.description }}
                    </div>
                    <div v-if="marketEmptyState.showRetry || marketEmptyState.showResetFilters" class="table-empty-state__actions">
                      <el-button
                        v-if="marketEmptyState.showRetry"
                        size="small"
                        type="primary"
                        plain
                        :loading="loadingMarket"
                        :disabled="loadingMarket || refreshCooldown > 0"
                        @click="retryLoadMarket"
                      >
                        {{ marketRetryButtonLabel }}
                      </el-button>
                      <el-button
                        v-if="marketEmptyState.showResetFilters"
                        size="small"
                        plain
                        @click="resetBaseFilters"
                      >
                        重置筛选条件
                      </el-button>
                    </div>
                  </el-empty>
                </template>
                <el-table-column label="底材名称" min-width="126">
                  <template #default="{ row }">
                    <div class="base-name-cell">
                      <img v-if="row.icon" :src="row.icon" alt="" class="base-icon" loading="lazy" />
                      <div class="base-name-cell__text">
                        <div class="base-name-cell__main">
                          {{ primaryBaseTitle(row) }}
                        </div>
                        <div v-if="secondaryBaseTitle(row)" class="base-name-cell__sub">
                          {{ secondaryBaseTitle(row) }}
                        </div>
                      </div>
                    </div>
                  </template>
                </el-table-column>

                <el-table-column :label="isInternational ? 'poe.ninja 参考价' : '价格'" :width="isInternational ? 110 : 136" align="right">
                  <template #default="{ row }">
                    <div v-if="isInternational" class="price-cell mono-num">
                      <strong class="price-cell__primary">
                        {{ formatPrimaryPrice(row.chaosValue, marketChaosPerDivine, priceUnit) }}
                      </strong>
                      <span v-if="formatSecondaryPrice(row.chaosValue, marketChaosPerDivine, priceUnit)" class="price-cell__sub">
                        {{ formatSecondaryPrice(row.chaosValue, marketChaosPerDivine, priceUnit) }}
                      </span>
                    </div>
                    <div
                      v-else
                      class="price-cell mono-num"
                      :title="formatBasePriceTooltip(row, effectiveBasePrice(row))"
                    >
                      <div class="price-cell__head">
                        <span
                          v-if="effectiveBasePrice(row).sourceLabel"
                          class="price-source-badge"
                          :class="`is-${effectiveBasePrice(row).source}`"
                        >
                          {{ effectiveBasePrice(row).sourceLabel }}
                        </span>
                        <strong class="price-cell__primary">
                          {{ formatPrimaryPrice(effectiveBasePrice(row).chaosValue, effectiveBasePrice(row).rateChaosPerDivine, priceUnit) }}
                        </strong>
                      </div>
                      <span
                        v-if="formatSecondaryPrice(effectiveBasePrice(row).chaosValue, effectiveBasePrice(row).rateChaosPerDivine, priceUnit)"
                        class="price-cell__sub"
                      >
                        {{ formatSecondaryPrice(effectiveBasePrice(row).chaosValue, effectiveBasePrice(row).rateChaosPerDivine, priceUnit) }}
                      </span>
                      <span
                        v-else-if="effectiveBasePrice(row).hasCnRealPrice && effectiveBasePrice(row).sellerCount"
                        class="price-cell__sub"
                      >
                        {{ effectiveBasePrice(row).sellerCount }} 卖家
                      </span>
                    </div>
                  </template>
                </el-table-column>

                <el-table-column label="物等" width="50" align="center">
                  <template #default="{ row }">
                    <span class="ilvl-badge mono-num">{{ row.itemLevel || '--' }}</span>
                  </template>
                </el-table-column>

                <el-table-column label="类别 / 势力" min-width="102">
                  <template #default="{ row }">
                    <div class="tag-stack">
                      <el-tag size="small" effect="plain" type="info">{{ row.categoryLabel }}</el-tag>
                      <el-tag
                        v-for="inf in row.influenceBadges"
                        :key="inf.id"
                        size="small"
                        effect="plain"
                        type="warning"
                      >
                        {{ isInternational ? `${inf.cn} / ${inf.en}` : inf.cn }}
                      </el-tag>
                    </div>
                  </template>
                </el-table-column>

                <el-table-column :label="isInternational ? '7日涨跌 / 挂单' : '国际7日 / 样本'" :width="isInternational ? 92 : 104" align="right">
                  <template #default="{ row }">
                    <div v-if="isInternational" class="trend-cell mono-num">
                      <span :class="changeClass(row.change7d)">{{ formatChange7d(row.change7d) }}</span>
                      <span class="trend-cell__count">{{ row.listingCount }} 挂单</span>
                    </div>
                    <div v-else class="trend-cell mono-num">
                      <span v-if="row.hasNinjaReference === false" class="muted">国服独有</span>
                      <span
                        v-else
                        :class="changeClass(row.change7d)"
                        title="poe.ninja 国际服 7 日趋势（仅供参考，非国服涨跌）"
                      >
                        {{ formatChange7d(row.change7d) }}
                      </span>
                      <span v-if="effectiveBasePrice(row).source === 'local'" class="trend-cell__count">
                        本服 {{ effectiveBasePrice(row).totalListings || effectiveBasePrice(row).sellerCount || 0 }} 挂单
                      </span>
                      <span v-else-if="effectiveBasePrice(row).source === 'crowdsourced' && effectiveBasePrice(row).sellerCount" class="trend-cell__count">
                        国服 {{ effectiveBasePrice(row).sellerCount }} 卖家
                      </span>
                      <span v-else-if="row.hasNinjaReference !== false" class="trend-cell__count">
                        国际 {{ row.listingCount }} 挂单
                      </span>
                      <span v-else class="trend-cell__count">国服实价</span>
                    </div>
                  </template>
                </el-table-column>

                <el-table-column label="本服实价核价" min-width="96">
                  <template #default="{ row }">
                    <div v-if="baseQuotes[row.id]" class="market-quote-cell">
                      <template v-if="baseQuotes[row.id].sampleCount > 0">
                        <strong v-if="isInternational" class="mono-num quote-main">
                          中位 {{ formatQuotePrice(baseQuotes[row.id]) }}
                        </strong>
                        <span class="quote-sub mono-num">
                          共 {{ baseQuotes[row.id].totalListings }} 条
                          <template v-if="baseQuotes[row.id].minChaos && baseQuotes[row.id].maxChaos">
                            · {{ Math.round(baseQuotes[row.id].minChaos) }}~{{ Math.round(baseQuotes[row.id].maxChaos) }}C
                          </template>
                        </span>
                      </template>
                      <span v-else-if="baseQuotes[row.id].totalListings > 0" class="quote-sub mono-num">
                        共 {{ baseQuotes[row.id].totalListings }} 条（暂无有效标价）
                      </span>
                      <span v-else class="muted">当前无在售挂单</span>
                      <el-button
                        link
                        type="primary"
                        size="small"
                        :loading="openingBaseTradeIds.has(row.id)"
                        @click="openBaseTrade(row)"
                      >
                        打开市集
                      </el-button>
                    </div>
                    <div v-else-if="baseQuoteErrors[row.id]" class="quote-error-cell">
                      <div class="quote-error-cell__head">
                        <el-tag
                          size="small"
                          effect="plain"
                          :type="baseQuoteErrors[row.id].kind === 'rate-limit' ? 'warning' : 'danger'"
                        >
                          {{ baseQuoteErrors[row.id].badge }}
                        </el-tag>
                        <el-button
                          v-if="baseQuoteErrors[row.id].needsLogin"
                          link
                          type="primary"
                          size="small"
                          @click="goAccountSettings"
                        >
                          去登录
                        </el-button>
                      </div>
                      <span class="quote-error" :title="baseQuoteErrors[row.id].message">
                        {{ baseQuoteErrors[row.id].message }}
                      </span>
                    </div>
                    <div v-else-if="row.crowdsourcedQuote" class="market-quote-cell">
                      <strong v-if="isInternational" class="mono-num quote-main">
                        {{ formatPrimaryPrice(row.crowdsourcedQuote.chaosValue, altChaosPerDivine, priceUnit) }}
                      </strong>
                      <span class="quote-sub mono-num">
                        {{ row.crowdsourcedQuote.confidence === 'local_verified' ? '本地已核' : '价格库已收录' }}
                        <template v-if="row.crowdsourcedQuote.updatedAt">
                          · {{ formatShortTime(row.crowdsourcedQuote.updatedAt) }}
                        </template>
                      </span>
                      <el-button
                        link
                        type="primary"
                        size="small"
                        :loading="openingBaseTradeIds.has(row.id)"
                        @click="openBaseTrade(row)"
                      >
                        打开市集
                      </el-button>
                    </div>
                    <div v-else class="market-quote-cell">
                      <span class="muted">未核价</span>
                      <el-button
                        link
                        type="primary"
                        size="small"
                        :loading="openingBaseTradeIds.has(row.id)"
                        @click="openBaseTrade(row)"
                      >
                        打开市集
                      </el-button>
                    </div>
                  </template>
                </el-table-column>

                <el-table-column label="操作" width="104" align="right" class-name="vb-action-col">
                  <template #default="{ row }">
                    <el-button
                      size="small"
                      plain
                      class="compact-action-btn"
                      :loading="checkingBaseIds.has(row.id)"
                      @click="checkSingleBase(row)"
                    >
                      本服核价
                    </el-button>
                  </template>
                </el-table-column>
              </el-table>

              <div v-if="filteredBaseItems.length > pageSize" class="pagination-wrap">
                <el-pagination
                  v-model:current-page="currentPage"
                  v-model:page-size="pageSize"
                  :page-sizes="[30, 50, 100]"
                  layout="total, sizes, prev, pager, next"
                  :total="filteredBaseItems.length"
                  small
                />
              </div>
            </el-card>
        </template>

        <!-- Tab 2：高价改造词缀组合 -->
        <template v-else-if="activeTab === 'alt-combos'">
            <el-card shadow="never" class="toolbar-card">
              <div class="alt-toolbar">
                <div class="alt-toolbar__left">
                  <el-input
                    v-model="altQuery"
                    size="small"
                    clearable
                    placeholder="搜索底材、目标词缀、用途…"
                    class="search-input"
                  >
                    <template #prefix><el-icon><Search /></el-icon></template>
                  </el-input>

                  <el-select v-model="altCategory" size="small" class="compact-select--wide">
                    <el-option value="all" label="全部分类" />
                    <el-option
                      v-for="cat in altCategories"
                      :key="cat.id"
                      :value="cat.id"
                      :label="cat.label"
                    />
                  </el-select>

                  <el-radio-group v-model="altRarityMode" size="small">
                    <el-radio-button value="magic">仅查魔法蓝装</el-radio-button>
                    <el-radio-button value="nonunique">不限非传奇</el-radio-button>
                  </el-radio-group>
                </div>

                <div class="alt-toolbar__right">
                  <span v-if="altCurrencyPrices.alterationChaos > 0" class="muted mono-num currency-ref">
                    改造 ≈ {{ altCurrencyPrices.alterationChaos }}C · 增幅 ≈ {{ altCurrencyPrices.augmentationChaos }}C
                  </span>
                  <span v-if="altPriceMeta.updatedAt" class="muted">
                    更新：{{ formatTime(altPriceMeta.updatedAt) }}
                    <template v-if="altCacheBadge">（{{ altCacheBadge }}）</template>
                  </span>
                  <el-button
                    size="small"
                    type="primary"
                    plain
                    :loading="refreshingAltPrices"
                    :disabled="refreshingAltPrices || altRefreshCooldown > 0"
                    @click="loadAltCombos({ force: true })"
                  >
                    {{ altRefreshButtonLabel }}
                  </el-button>
                  <el-button size="small" @click="customDialogVisible = true">
                    <el-icon><Plus /></el-icon>
                    新增关注组合
                  </el-button>
                  <el-button
                    v-if="batchProgress.running"
                    size="small"
                    type="danger"
                    plain
                    @click="cancelBatchCheck"
                  >
                    取消批量核价
                  </el-button>
                  <el-button
                    v-else
                    size="small"
                    type="primary"
                    :disabled="!filteredAltCombos.length"
                    @click="startBatchCheck"
                  >
                    {{ selectedAltComboIds.length ? `批量核价已选 (${selectedAltComboIds.length})` : `批量核价当前列表 (${filteredAltCombos.length})` }}
                  </el-button>
                </div>
              </div>

              <!-- 批量核价进度条 -->
              <div v-if="batchProgress.running" class="batch-progress">
                <div class="batch-progress__row">
                  <span>
                    正在安全串行核价：{{ batchProgress.currentTitle || '准备中…' }}
                    （{{ batchProgress.current }} / {{ batchProgress.total }}）
                  </span>
                  <span v-if="batchProgress.waitSeconds > 0" class="rate-wait-pill">
                    遵循官方限流，等待约 {{ batchProgress.waitSeconds }} 秒…
                  </span>
                </div>
                <el-progress
                  :percentage="batchProgress.total ? Math.round((batchProgress.current / batchProgress.total) * 100) : 0"
                  :stroke-width="6"
                  :show-text="false"
                />
              </div>
            </el-card>

            <el-card shadow="never" class="table-card">
              <el-table
                v-loading="loadingAltCombos"
                :data="sortedAltCombos"
                row-key="id"
                stripe
                size="small"
                class="vb-table vb-table--alt"
                empty-text="暂无匹配的改造词缀组合"
                @selection-change="onAltSelectionChange"
                @sort-change="onAltSortChange"
              >
                <el-table-column type="selection" width="32" align="center" />

                <el-table-column label="底材与组合说明" min-width="116">
                  <template #default="{ row }">
                    <div class="combo-item-cell">
                      <div
                        class="combo-base-icon-box"
                        :class="{
                          'is-fallback': !altComboIconSrc(row),
                          'is-loading': Boolean(altComboIconSrc(row)) && !isAltIconLoaded(row)
                        }"
                        :title="isInternational ? `${row.baseNameCn} / ${row.baseNameEn}` : row.baseNameCn"
                      >
                        <img
                          v-if="altComboIconSrc(row)"
                          :key="altComboIconSrc(row)"
                          :src="altComboIconSrc(row)"
                          :alt="row.baseNameCn || row.baseNameEn || ''"
                          class="combo-base-icon-box__img"
                          :class="{ 'is-loaded': isAltIconLoaded(row) }"
                          loading="lazy"
                          decoding="async"
                          @load="onAltIconLoad(altComboIconSrc(row))"
                          @error="onAltIconError(altComboIconSrc(row))"
                        />
                        <svg
                          v-if="!altComboIconSrc(row) || !isAltIconLoaded(row)"
                          class="combo-base-icon-box__placeholder"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="1.5"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          aria-hidden="true"
                        >
                          <template v-if="altComboPlaceholderKind(row) === 'flask'">
                            <path d="M9 3h6" />
                            <path d="M10 3v4.2l-4.2 7.3A3.2 3.2 0 0 0 8.6 19.5h6.8a3.2 3.2 0 0 0 2.8-5L14 7.2V3" />
                            <path d="M7.8 14.2h8.4" />
                          </template>
                          <template v-else-if="altComboPlaceholderKind(row) === 'wand'">
                            <path d="M5 19L16 8" />
                            <path d="M15 5l1.2 2.2L18.5 8l-2.3.8L15 11l-.8-2.2L12 8l2.2-.8L15 5z" />
                          </template>
                          <template v-else-if="altComboPlaceholderKind(row) === 'dagger'">
                            <path d="M18 4l-9.5 9.5" />
                            <path d="M18 4l-2 6-5.5 5.5" />
                            <path d="M7.5 12.5l4 4" />
                            <path d="M6 18l3-3" />
                          </template>
                          <template v-else-if="altComboPlaceholderKind(row) === 'bow'">
                            <path d="M7 5c5 2 8 6 10 14" />
                            <path d="M7 5l10 14" />
                            <path d="M10 15l7-7" />
                            <path d="M14 8h3v3" />
                          </template>
                          <template v-else-if="altComboPlaceholderKind(row) === 'armour'">
                            <path d="M8 5l2.5 1.8h3L16 5l3 2.5-1.8 3.5L16 10.5V19H8v-8.5L6.8 11 5 7.5 8 5z" />
                          </template>
                          <template v-else-if="altComboPlaceholderKind(row) === 'shield'">
                            <path d="M12 4l6.5 2.5v5.2c0 4.2-2.7 7-6.5 8.3-3.8-1.3-6.5-4.1-6.5-8.3V6.5L12 4z" />
                          </template>
                          <template v-else-if="altComboPlaceholderKind(row) === 'amulet'">
                            <path d="M8 5c1 3 2.5 4.5 4 4.5S15 8 16 5" />
                            <path d="M12 9.5l3.5 4.8L12 19.5l-3.5-5.2L12 9.5z" />
                          </template>
                          <template v-else-if="altComboPlaceholderKind(row) === 'ring'">
                            <circle cx="12" cy="13.5" r="5.2" />
                            <path d="M9.8 8.3L12 5.5l2.2 2.8" />
                          </template>
                          <template v-else-if="altComboPlaceholderKind(row) === 'belt'">
                            <rect x="3.5" y="9" width="17" height="6" rx="1.8" />
                            <rect x="9.5" y="8" width="5" height="8" rx="1" />
                          </template>
                          <template v-else-if="altComboPlaceholderKind(row) === 'cluster'">
                            <polygon points="12,4 18.5,8.2 18.5,15.8 12,20 5.5,15.8 5.5,8.2" />
                            <circle cx="12" cy="12" r="2.2" />
                          </template>
                          <template v-else>
                            <rect x="5" y="5" width="14" height="14" rx="2.5" />
                            <path d="M9 12h6M12 9v6" />
                          </template>
                        </svg>
                      </div>
                      <div class="combo-title-cell">
                        <div class="combo-title-cell__head">
                          <strong>{{ row.title }}</strong>
                          <el-tag v-if="!row.builtin" size="small" type="success" effect="plain">自定义</el-tag>
                        </div>
                        <div class="combo-title-cell__base">
                          <span>{{ isInternational ? `${row.baseNameCn} / ${row.baseNameEn}` : row.baseNameCn }}</span>
                          <span class="ilvl-badge mono-num">物等 {{ row.minItemLevel }}+</span>
                        </div>
                        <div v-if="row.note" class="combo-title-cell__note">{{ row.note }}</div>
                      </div>
                    </div>
                  </template>
                </el-table-column>

                <el-table-column label="目标改造词缀" min-width="112">
                  <template #default="{ row }">
                    <div class="target-list">
                      <div v-for="(t, idx) in row.resolvedTargets" :key="idx" class="target-chip">
                        <el-tag size="small" :type="t.affixType === 'prefix' ? 'primary' : 'success'" effect="plain">
                          {{ t.affixType === 'prefix' ? '前' : '后' }} T{{ t.minTier }}
                        </el-tag>
                        <span class="target-chip__text">{{ t.bestTierTextCn || t.labelCn || t.bestTierText }}</span>
                      </div>
                    </div>
                  </template>
                </el-table-column>

                <el-table-column
                  prop="estimatedCost"
                  label="改造期望成本"
                  width="116"
                  align="right"
                  sortable="custom"
                  :sort-orders="['ascending', 'descending', null]"
                >
                  <template #default="{ row }">
                    <el-tooltip
                      v-if="row.estimate"
                      placement="top"
                      :content="`纯改造：约 ${row.estimate.altOnly.expectedAlts} 颗（概率 ${formatProbabilityPercent(row.estimate.altOnly.hitProbability)}）；改造+增幅：约 ${row.estimate.altAug.expectedAlts} 改造 + ${row.estimate.altAug.expectedAugs} 增幅（概率 ${formatProbabilityPercent(row.estimate.altAug.hitProbability)}）`"
                    >
                      <div class="cost-cell mono-num">
                        <strong>{{ formatPrimaryPrice(row.estimate.estimatedChaos, altChaosPerDivine, priceUnit) }}</strong>
                        <span class="cost-cell__orbs">
                          {{ row.estimate.altAug.expectedAlts }} 改 + {{ row.estimate.altAug.expectedAugs }} 增
                        </span>
                      </div>
                    </el-tooltip>
                    <span v-else class="muted">--</span>
                  </template>
                </el-table-column>

                <el-table-column
                  prop="marketPrice"
                  label="本服实价"
                  width="96"
                  sortable="custom"
                  :sort-orders="['ascending', 'descending', null]"
                >
                  <template #default="{ row }">
                    <div v-if="altQuotes[row.id]" class="market-quote-cell">
                      <template v-if="altQuotes[row.id].sampleCount > 0">
                        <strong class="mono-num quote-main">中位 {{ formatQuotePrice(altQuotes[row.id]) }}</strong>
                        <span class="quote-sub mono-num">共 {{ altQuotes[row.id].totalListings }} 条</span>
                      </template>
                      <span v-else-if="altQuotes[row.id].totalListings > 0" class="quote-sub mono-num">
                        共 {{ altQuotes[row.id].totalListings }} 条（暂无有效标价）
                      </span>
                      <span v-else class="muted">无在售挂单</span>
                      <el-button
                        link
                        type="primary"
                        size="small"
                        :loading="openingAltTradeIds.has(row.id)"
                        @click="openAltComboTrade(row)"
                      >
                        打开市集
                      </el-button>
                    </div>
                    <div v-else-if="altQuoteErrors[row.id]" class="quote-error-cell">
                      <div class="quote-error-cell__head">
                        <el-tag
                          size="small"
                          effect="plain"
                          :type="altQuoteErrors[row.id].kind === 'rate-limit' ? 'warning' : 'danger'"
                        >
                          {{ altQuoteErrors[row.id].badge }}
                        </el-tag>
                        <el-button
                          v-if="altQuoteErrors[row.id].needsLogin"
                          link
                          type="primary"
                          size="small"
                          @click="goAccountSettings"
                        >
                          去登录
                        </el-button>
                      </div>
                      <span class="quote-error" :title="altQuoteErrors[row.id].message">
                        {{ altQuoteErrors[row.id].message }}
                      </span>
                    </div>
                    <div v-else class="market-quote-cell">
                      <span class="muted">点击核价</span>
                      <el-button
                        link
                        type="primary"
                        size="small"
                        :loading="openingAltTradeIds.has(row.id)"
                        @click="openAltComboTrade(row)"
                      >
                        打开市集
                      </el-button>
                    </div>
                  </template>
                </el-table-column>

                <el-table-column
                  prop="estimatedMargin"
                  label="预估差价"
                  width="90"
                  align="right"
                  sortable="custom"
                  :sort-orders="['ascending', 'descending', null]"
                >
                  <template #default="{ row }">
                    <template v-if="marginFor(row)">
                      <div class="margin-cell mono-num" :class="marginFor(row).profitable ? 'is-profit' : 'is-loss'">
                        <strong>{{ formatSignedPriceDiff(marginFor(row).diffChaos, altChaosPerDivine, priceUnit) }}</strong>
                        <span>{{ marginFor(row).roiPct > 0 ? '+' : '' }}{{ marginFor(row).roiPct }}%</span>
                      </div>
                    </template>
                    <span v-else class="muted">--</span>
                  </template>
                </el-table-column>

                <el-table-column label="操作" width="122" align="right" class-name="vb-action-col">
                  <template #default="{ row }">
                    <div class="row-actions">
                      <el-button
                        size="small"
                        plain
                        class="compact-action-btn"
                        :loading="checkingAltIds.has(row.id)"
                        :disabled="batchProgress.running"
                        @click="checkSingleAltCombo(row)"
                      >
                        核价
                      </el-button>
                      <el-button
                        size="small"
                        type="primary"
                        plain
                        class="compact-action-btn"
                        @click="goCraftAltCombo(row)"
                      >
                        去洗装
                      </el-button>
                      <el-button
                        v-if="!row.builtin"
                        size="small"
                        type="danger"
                        link
                        @click="deleteCustomCombo(row)"
                      >
                        删除
                      </el-button>
                    </div>
                  </template>
                </el-table-column>
              </el-table>
            </el-card>
        </template>

        <!-- Tab 3：Boss 利润 -->
        <BossProfitPanel
          v-else-if="activeTab === 'boss-profit'"
          :server-id="serverState.serverId || currentServer.id"
          :server-label="serverLabel"
          :auth-league="authLeague"
          :can-market-check="canMarketCheck"
          :price-unit="priceUnit"
          :focused-boss-id="focusedBossId"
          :focus-token="bossFocusToken"
          @rate-change="onBossProfitRateChange"
          @view-mode-change="onBossProfitViewModeChange"
          @go-account-settings="goAccountSettings"
        />

        <!-- Tab 4：野兽行情 -->
        <BeastMarketPanel
          v-else
          :server-id="serverState.serverId || currentServer.id"
          :server-label="serverLabel"
          :auth-league="authLeague"
          :can-market-check="canMarketCheck"
          :price-unit="priceUnit"
          @rate-change="onBeastMarketRateChange"
          @go-account-settings="goAccountSettings"
        />

        <CustomAltComboDialog
          v-model="customDialogVisible"
          :chaos-per-divine="altChaosPerDivine"
          @saved="onCustomComboSaved"
        />
  </PrimaryPageShell>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { InfoFilled, Plus, Search, WarningFilled } from '@element-plus/icons-vue'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import { electronApi } from '@/api/electron.js'
import { currentServer } from '@/utils/serverContext.js'
import { recordFeatureUsage } from '@/utils/featureUsage.js'
import { usePresetStore } from '@/stores/preset.js'
import { useFeatureModulesStore } from '@/stores/featureModules.js'
import { usePoeAccountStore } from '@/stores/poeAccount.js'
import BossProfitPanel from './BossProfitPanel.vue'
import BeastMarketPanel from './BeastMarketPanel.vue'
import CustomAltComboDialog from './CustomAltComboDialog.vue'
import { applyAltComboToPresetStore } from './craftTransfer.js'
import {
  buildBaseMarketNoticeText,
  buildMarketBaseIconLookup,
  buildMarketRateSignature,
  buildMarketRefreshFeedback,
  classifyMarketQuoteError,
  computeEstimatedMargin,
  countBaseRowsWithCnRealPrice,
  ensureMinLoadingDuration,
  filterBaseMarketItems,
  formatChange7d,
  formatChaosValue,
  formatMarketCacheBadge,
  formatMarketRefreshButtonLabel,
  formatPrimaryPrice,
  formatProbabilityPercent,
  formatSecondaryPrice,
  formatSignedPriceDiff,
  formatValuableBasesError,
  resolveAltComboIconCandidates,
  resolveAltComboPlaceholderKind,
  resolveBaseRowEffectivePrice,
  resolveCnBaseChaosPerDivine,
  resolveMarketEmptyState,
  resolveMarketQuoteChaos,
  resolveValuableBasesChaosPerDivine,
  shouldRefreshAltCombosAfterMarket,
  sortAltComboRows
} from './formatting.js'

const route = useRoute()
const router = useRouter()
const presetStore = usePresetStore()
const featureModulesStore = useFeatureModulesStore()
const poeAccountStore = usePoeAccountStore()

const VALUABLE_BASES_TABS = [
  { name: 'bases', label: '高价底材榜' },
  { name: 'alt-combos', label: '高价改造词缀组合' },
  { name: 'boss-profit', label: 'Boss 利润' },
  { name: 'beasts', label: '野兽行情' }
]
const VALID_TAB_NAMES = new Set(VALUABLE_BASES_TABS.map((t) => t.name))
const initialRouteTab = String(route.query?.tab || '').trim()
const initialRouteBossId = String(route.query?.bossId || '').trim()
const activeTab = ref(
  VALID_TAB_NAMES.has(initialRouteTab)
    ? initialRouteTab
    : (initialRouteBossId ? 'boss-profit' : 'bases')
)
const focusedBossId = computed(() => String(route.query?.bossId || '').trim())
const bossFocusToken = computed(() => String(route.query?.focusSeq || route.query?.focusAt || '').trim())
const pageShellRef = ref(null)
const bossProfitViewMode = ref('detail')
const isBossProfitSplitMode = computed(() => activeTab.value === 'boss-profit' && bossProfitViewMode.value === 'detail')
const bossProfitChaosPerDivine = ref(0)
const beastMarketChaosPerDivine = ref(0)
const priceUnit = ref('auto')
const pageError = ref('')

const BOSS_SPLIT_MEDIA_QUERY = '(min-width: 1161px)'
let bossSplitMediaQueryList = null

function onBossProfitViewModeChange(mode) {
  bossProfitViewMode.value = mode === 'compare' ? 'compare' : 'detail'
}

function handleBossSplitMediaChange(event) {
  if (event?.matches && isBossProfitSplitMode.value) {
    pageShellRef.value?.setScrollTop(0)
  }
}

watch(activeTab, (tab) => {
  if (tab === 'boss-profit') {
    bossProfitViewMode.value = 'detail'
    pageShellRef.value?.setScrollTop(0)
  }
})

watch(isBossProfitSplitMode, (locked) => {
  if (locked) {
    pageShellRef.value?.setScrollTop(0)
  }
})

const serverState = ref({
  serverId: currentServer.id,
  serverLabel: currentServer.label,
  auth: { authenticated: false, league: '', accountName: '' }
})
const ninjaLeagues = ref([])
const selectedNinjaLeague = ref('')
const leaguesFallback = ref(false)

const loadingMarket = ref(false)
const hasLoadedMarket = ref(false)
const marketError = ref('')
const baseItems = ref([])
const marketMeta = reactive({
  league: '',
  updatedAt: '',
  fromCache: false,
  stale: false,
  chaosPerDivine: 0,
  currencyRates: null,
  cnLeague: '',
  cnChaosPerDivine: 0,
  cnUpdatedAt: '',
  warnings: []
})
const refreshCooldown = ref(0)
let cooldownTimer = null
const refreshingAltPrices = ref(false)
const altRefreshCooldown = ref(0)
let altCooldownTimer = null
let isUnmounted = false
const altPriceMeta = reactive({
  updatedAt: '',
  fromCache: true,
  stale: false
})

const filters = reactive({
  query: '',
  minItemLevel: 84,
  category: 'all',
  influenceMode: 'all',
  minChaos: 10,
  hideLowConfidence: true,
  cnRealPriceOnly: false,
  sortBy: 'chaosDesc'
})
const minPricePreset = ref('10')
const currentPage = ref(1)
const pageSize = ref(50)

const checkingBaseIds = ref(new Set())
const openingBaseTradeIds = ref(new Set())
const baseQuotes = reactive({})
const baseQuoteErrors = reactive({})

// Tab 2 状态
const loadingAltCombos = ref(false)
const altCombos = ref([])
const altCategories = ref([])
const altCurrencyPrices = ref({ chaosPerDivine: 0, alterationChaos: 0, augmentationChaos: 0, source: 'fallback' })
const altQuery = ref('')
const altCategory = ref('all')
const altRarityMode = ref('magic')
const altSort = reactive({
  prop: '',
  order: ''
})
const selectedAltComboIds = ref([])
const checkingAltIds = ref(new Set())
const openingAltTradeIds = ref(new Set())
const altQuotes = reactive({})
const altQuoteErrors = reactive({})
const customDialogVisible = ref(false)
const failedAltIconUrls = reactive({})
const loadedAltIconUrls = reactive({})

const batchProgress = reactive({
  running: false,
  current: 0,
  total: 0,
  currentTitle: '',
  waitSeconds: 0
})

let unsubscribeBatchProgress = null
let altCombosRequestSeq = 0
let lastSyncedMarketRateSig = ''
let interactionTrackingReady = false

function markValuableBasesInteraction() {
  recordFeatureUsage('valuable_bases', { throttleMs: 30_000 })
}

const isInternational = computed(() => (serverState.value.serverId || currentServer.id) === 'international')
const serverLabel = computed(() => serverState.value.serverLabel || currentServer.label)
const authAuthenticated = computed(() =>
  Boolean(poeAccountStore.status?.authenticated || serverState.value.auth?.authenticated)
)
const authLeague = computed(() =>
  String(poeAccountStore.settings?.league || serverState.value.auth?.league || '').trim()
)
const canMarketCheck = computed(() => {
  if (!authLeague.value) return false
  return isInternational.value ? true : authAuthenticated.value
})
const marketCacheBadge = computed(() => formatMarketCacheBadge({
  updatedAt: marketMeta.updatedAt,
  fromCache: marketMeta.fromCache,
  stale: marketMeta.stale
}))
const marketRefreshButtonLabel = computed(() => formatMarketRefreshButtonLabel({
  loading: loadingMarket.value,
  cooldown: refreshCooldown.value,
  idleLabel: '刷新行情',
  loadingLabel: '刷新中...',
  cooldownPrefix: '冷却'
}))
const marketRetryButtonLabel = computed(() => formatMarketRefreshButtonLabel({
  loading: loadingMarket.value,
  cooldown: refreshCooldown.value,
  idleLabel: '重新加载行情',
  loadingLabel: '刷新中...',
  cooldownPrefix: '请等待'
}))
const altCacheBadge = computed(() => formatMarketCacheBadge({
  updatedAt: altPriceMeta.updatedAt,
  fromCache: altPriceMeta.fromCache,
  stale: altPriceMeta.stale
}))
const altRefreshButtonLabel = computed(() => formatMarketRefreshButtonLabel({
  loading: refreshingAltPrices.value,
  cooldown: altRefreshCooldown.value,
  idleLabel: '刷新行情',
  loadingLabel: '刷新中...',
  cooldownPrefix: '冷却'
}))

const marketChaosPerDivine = computed(() =>
  resolveValuableBasesChaosPerDivine({
    isInternational: isInternational.value,
    marketChaosPerDivine: marketMeta.chaosPerDivine,
    altChaosPerDivine: altCurrencyPrices.value?.chaosPerDivine,
    scope: 'market'
  })
)

const altChaosPerDivine = computed(() =>
  resolveValuableBasesChaosPerDivine({
    isInternational: isInternational.value,
    marketChaosPerDivine: marketMeta.chaosPerDivine,
    altChaosPerDivine: altCurrencyPrices.value?.chaosPerDivine,
    scope: 'alt'
  })
)

const cnBaseChaosPerDivine = computed(() =>
  resolveCnBaseChaosPerDivine({
    isInternational: isInternational.value,
    marketCnChaosPerDivine: marketMeta.cnChaosPerDivine,
    altChaosPerDivine: altChaosPerDivine.value,
    altPriceSource: altCurrencyPrices.value?.source
  })
)

const minPriceDivineRate = computed(() => {
  if (isInternational.value) return marketChaosPerDivine.value || 150
  return cnBaseChaosPerDivine.value || marketChaosPerDivine.value || 150
})

const headerChaosPerDivine = computed(() => {
  if (activeTab.value === 'boss-profit') {
    return bossProfitChaosPerDivine.value || altChaosPerDivine.value || marketChaosPerDivine.value
  }
  if (activeTab.value === 'beasts') {
    return beastMarketChaosPerDivine.value || altChaosPerDivine.value || (isInternational.value ? marketChaosPerDivine.value : 0)
  }
  if (activeTab.value === 'alt-combos') {
    return altChaosPerDivine.value
  }
  return isInternational.value
    ? (marketChaosPerDivine.value || altChaosPerDivine.value)
    : (cnBaseChaosPerDivine.value || marketChaosPerDivine.value)
})

function onBossProfitRateChange(payload) {
  bossProfitChaosPerDivine.value = Number(payload?.chaosPerDivine) || 0
}

function onBeastMarketRateChange(payload) {
  beastMarketChaosPerDivine.value = Number(payload?.chaosPerDivine) || 0
}

watch(() => [route.query?.tab, route.query?.bossId, route.query?.focusSeq, route.query?.focusAt], ([tab, bossId]) => {
  const normalizedTab = String(tab || '').trim()
  const normalizedBossId = String(bossId || '').trim()
  if (VALID_TAB_NAMES.has(normalizedTab) && activeTab.value !== normalizedTab) {
    activeTab.value = normalizedTab
  } else if (normalizedBossId && activeTab.value !== 'boss-profit') {
    activeTab.value = 'boss-profit'
  }
})

const cnRealPriceTotalCount = computed(() => {
  if (isInternational.value) return 0
  return countBaseRowsWithCnRealPrice(baseItems.value, {
    baseQuotes: { ...baseQuotes },
    cnChaosPerDivine: cnBaseChaosPerDivine.value
  })
})

const baseMarketNoticeText = computed(() => buildBaseMarketNoticeText({
  isInternational: isInternational.value,
  cnRealPriceCount: cnRealPriceTotalCount.value,
  totalCount: baseItems.value.length,
  cnLeague: marketMeta.cnLeague || authLeague.value
}))

const filteredBaseItems = computed(() => filterBaseMarketItems(baseItems.value, filters, {
  isInternational: isInternational.value,
  baseQuotes: { ...baseQuotes },
  cnChaosPerDivine: cnBaseChaosPerDivine.value,
  marketChaosPerDivine: marketChaosPerDivine.value
}))
const marketBaseIconLookup = computed(() => buildMarketBaseIconLookup(baseItems.value))
const pagedBaseItems = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value
  return filteredBaseItems.value.slice(start, start + pageSize.value)
})
const pagedEffectivePriceMap = computed(() => {
  const map = new Map()
  const quotesSnapshot = { ...baseQuotes }
  for (const row of pagedBaseItems.value) {
    map.set(row.id, resolveBaseRowEffectivePrice(row, {
      isInternational: isInternational.value,
      localQuote: quotesSnapshot[row.id],
      cnChaosPerDivine: cnBaseChaosPerDivine.value,
      marketChaosPerDivine: marketChaosPerDivine.value
    }))
  }
  return map
})
const marketEmptyState = computed(() => resolveMarketEmptyState({
  loading: loadingMarket.value,
  error: marketError.value,
  hasLoaded: hasLoadedMarket.value,
  totalItems: baseItems.value.length,
  filteredItems: filteredBaseItems.value.length,
  league: marketMeta.league || selectedNinjaLeague.value,
  cnRealPriceOnly: !isInternational.value && Boolean(filters.cnRealPriceOnly)
}))

const filteredAltCombos = computed(() => {
  const q = altQuery.value.trim().toLowerCase()
  return altCombos.value.filter((item) => {
    if (altCategory.value !== 'all' && item.category !== altCategory.value) return false
    if (!q) return true
    const hay = [
      item.title,
      item.note,
      item.baseNameCn,
      item.baseNameEn,
      ...(item.resolvedTargets || []).flatMap((t) => [
        t.bestTierTextCn,
        t.cnEffectKey,
        t.labelCn,
        t.labelEn,
        t.bestTierText,
        t.enEffectKey,
        t.effectKey
      ])
    ].filter(Boolean).join(' ').toLowerCase()
    return q.split(/\s+/).filter(Boolean).every((tok) => hay.includes(tok))
  })
})

const sortedAltCombos = computed(() => sortAltComboRows(filteredAltCombos.value, {
  sortProp: altSort.prop,
  sortOrder: altSort.order,
  quotes: altQuotes,
  chaosPerDivine: altChaosPerDivine.value
}))

function onAltSortChange({ prop, order } = {}) {
  altSort.prop = order ? String(prop || '') : ''
  altSort.order = order || ''
}

watch(filters, () => {
  currentPage.value = 1
  if (interactionTrackingReady) markValuableBasesInteraction()
}, { deep: true })

watch([activeTab, altCategory, altQuery, altRarityMode], () => {
  if (interactionTrackingReady) markValuableBasesInteraction()
})

watch(altRarityMode, () => {
  for (const key of Object.keys(altQuotes)) delete altQuotes[key]
  for (const key of Object.keys(altQuoteErrors)) delete altQuoteErrors[key]
})

watch(
  () => [poeAccountStore.status?.authenticated, poeAccountStore.status?.accountName, poeAccountStore.settings?.league],
  ([authenticated, accountName, league]) => {
    if (!serverState.value?.auth) return
    serverState.value.auth = {
      ...serverState.value.auth,
      authenticated: Boolean(authenticated),
      accountName: String(accountName || ''),
      league: String(league || '').trim()
    }
  }
)

function primaryBaseTitle(row) {
  return isInternational.value ? `${row.displayNameCn} · ${row.displayNameEn}` : row.displayNameCn
}

function secondaryBaseTitle(row) {
  if (isInternational.value) return ''
  return row.displayNameEn && row.displayNameEn !== row.displayNameCn ? row.displayNameEn : ''
}

function changeClass(val) {
  const num = Number(val)
  if (!Number.isFinite(num) || num === 0) return 'muted'
  return num > 0 ? 'trend-up' : 'trend-down'
}

function formatTime(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return String(iso)
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function formatShortTime(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const mi = String(date.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}`
}

function effectiveBasePrice(row) {
  return pagedEffectivePriceMap.value.get(row?.id) || resolveBaseRowEffectivePrice(row, {
    isInternational: isInternational.value,
    localQuote: baseQuotes[row?.id],
    cnChaosPerDivine: cnBaseChaosPerDivine.value,
    marketChaosPerDivine: marketChaosPerDivine.value
  })
}

function formatBasePriceTooltip(row, eff) {
  if (!eff) return ''
  const parts = []
  if (eff.source === 'local') {
    parts.push('来源：本次本服市集核价实价')
    if (eff.totalListings > 0) parts.push(`在售挂单：${eff.totalListings} 条`)
    if (eff.updatedAt) parts.push(`核价时间：${formatShortTime(eff.updatedAt)}`)
  } else if (eff.source === 'crowdsourced') {
    parts.push(`来源：国服价格库${eff.confidence === 'local_verified' ? '（本地已核）' : '众包实价'}`)
    if (eff.sellerCount) parts.push(`卖家样本：${eff.sellerCount}`)
    if (eff.updatedAt) parts.push(`更新时间：${formatShortTime(eff.updatedAt)}`)
  } else if (eff.source === 'ninja') {
    parts.push('来源：poe.ninja 国际服参考价（当前无国服实价）')
  }
  if (eff.hasCnRealPrice && eff.ninjaChaosValue > 0) {
    parts.push(`国际服参考：${formatPrimaryPrice(eff.ninjaChaosValue, marketChaosPerDivine.value, priceUnit.value)}`)
  }
  return parts.join(' | ')
}

function formatQuotePrice(quote) {
  if (!quote) return '--'
  const rate = isInternational.value ? altChaosPerDivine.value : cnBaseChaosPerDivine.value
  const chaos = resolveMarketQuoteChaos(quote, rate)
  if (chaos !== null && chaos > 0) {
    return formatPrimaryPrice(chaos, rate, priceUnit.value)
  }
  if (quote.dominantMedian > 0 && quote.dominantCurrency) {
    return `${quote.dominantMedian} ${quote.dominantCurrency}`
  }
  return '--'
}

function marginFor(combo) {
  return computeEstimatedMargin(altQuotes[combo.id], combo.estimate, altChaosPerDivine.value)
}

function altComboIconSrc(combo) {
  const candidates = resolveAltComboIconCandidates(combo, {
    marketIconLookup: marketBaseIconLookup.value,
    quote: altQuotes[combo?.id]
  })
  return candidates.find((url) => !failedAltIconUrls[url]) || ''
}

function isAltIconLoaded(combo) {
  const src = altComboIconSrc(combo)
  return Boolean(src && loadedAltIconUrls[src])
}

function onAltIconLoad(url) {
  if (url) loadedAltIconUrls[url] = true
}

function onAltIconError(url) {
  if (url) {
    failedAltIconUrls[url] = true
    delete loadedAltIconUrls[url]
  }
}

function altComboPlaceholderKind(combo) {
  return resolveAltComboPlaceholderKind(combo)
}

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

function startAltCooldown(seconds) {
  altRefreshCooldown.value = Math.max(0, Math.trunc(seconds))
  if (altCooldownTimer) clearInterval(altCooldownTimer)
  if (altRefreshCooldown.value <= 0) return
  altCooldownTimer = setInterval(() => {
    altRefreshCooldown.value -= 1
    if (altRefreshCooldown.value <= 0) {
      clearInterval(altCooldownTimer)
      altCooldownTimer = null
    }
  }, 1000)
}

function onMinPricePresetChange(value) {
  if (value === '1d') {
    filters.minChaos = Math.round(minPriceDivineRate.value || 150)
  } else if (value !== 'custom') {
    filters.minChaos = Number(value) || 0
  }
}

function goAccountSettings() {
  void router.push('/settings?tab=general&section=account')
}

function resetBaseFilters() {
  filters.query = ''
  filters.minItemLevel = 0
  filters.category = 'all'
  filters.influenceMode = 'all'
  filters.minChaos = 0
  filters.hideLowConfidence = false
  filters.cnRealPriceOnly = false
  filters.sortBy = 'chaosDesc'
  minPricePreset.value = '0'
  currentPage.value = 1
}

async function openBaseTrade(row) {
  markValuableBasesInteraction()
  const next = new Set(openingBaseTradeIds.value)
  next.add(row.id)
  openingBaseTradeIds.value = next
  try {
    const res = await electronApi.valuableBases.openBaseTrade({
      entry: row,
      league: authLeague.value,
      tradeUrl: baseQuotes[row.id]?.tradeUrl || ''
    })
    if (!res?.success) {
      const classified = classifyMarketQuoteError(res?.error, '无法打开市集页面')
      ElMessage.warning(classified.message)
    }
  } catch (error) {
    ElMessage.warning(formatValuableBasesError(error, '无法打开市集页面'))
  } finally {
    const after = new Set(openingBaseTradeIds.value)
    after.delete(row.id)
    openingBaseTradeIds.value = after
  }
}

async function openAltComboTrade(combo) {
  markValuableBasesInteraction()
  const next = new Set(openingAltTradeIds.value)
  next.add(combo.id)
  openingAltTradeIds.value = next
  try {
    const res = await electronApi.valuableBases.openAltComboTrade({
      comboId: combo.id,
      rarityMode: altRarityMode.value,
      league: authLeague.value,
      tradeUrl: altQuotes[combo.id]?.tradeUrl || ''
    })
    if (!res?.success) {
      const classified = classifyMarketQuoteError(res?.error, '无法打开市集页面')
      ElMessage.warning(classified.message)
    }
  } catch (error) {
    ElMessage.warning(formatValuableBasesError(error, '无法打开市集页面'))
  } finally {
    const after = new Set(openingAltTradeIds.value)
    after.delete(combo.id)
    openingAltTradeIds.value = after
  }
}

async function loadState() {
  try {
    const res = await electronApi.valuableBases.getState()
    if (!res?.success) {
      const msg = formatValuableBasesError(res?.error, '无法获取高价底材模块状态')
      pageError.value = msg
      return
    }
    if (res.data) {
      serverState.value = res.data
      leaguesFallback.value = Boolean(res.data.leaguesFallback)
      if (Array.isArray(res.data.ninjaLeagues) && res.data.ninjaLeagues.length) {
        ninjaLeagues.value = res.data.ninjaLeagues
      }
      if (!selectedNinjaLeague.value && !res.data.leaguesFallback && res.data.defaultNinjaLeague) {
        selectedNinjaLeague.value = res.data.defaultNinjaLeague
      }
      if (Array.isArray(res.data.altComboCategories)) {
        altCategories.value = res.data.altComboCategories
      }
    }
  } catch (error) {
    pageError.value = formatValuableBasesError(error, '无法获取高价底材模块状态')
  }
}

async function loadMarket({ force = false, clearLeagueOnFallback = false } = {}) {
  if (force && loadingMarket.value) return
  if (force && interactionTrackingReady) markValuableBasesInteraction()
  const startedAt = Date.now()
  const hadExistingItems = baseItems.value.length > 0
  loadingMarket.value = true
  marketError.value = ''
  pageError.value = ''
  const requestLeague = (force || clearLeagueOnFallback) && leaguesFallback.value
    ? ''
    : selectedNinjaLeague.value
  try {
    const res = await electronApi.valuableBases.fetchMarket({
      league: requestLeague,
      force
    })
    if (force) {
      await ensureMinLoadingDuration(startedAt)
    }
    if (isUnmounted) return
    if (!res?.success) {
      const msg = formatValuableBasesError(res?.error, '拉取 poe.ninja 底材行情失败')
      marketError.value = msg
      pageError.value = msg
      hasLoadedMarket.value = true
      if (force) {
        const feedback = buildMarketRefreshFeedback({}, {
          ok: false,
          hasCachedData: hadExistingItems,
          sourceLabel: 'poe.ninja',
          errorMessage: msg
        })
        ElMessage[feedback.type](feedback.message)
      }
      return
    }
    const data = res.data || {}
    baseItems.value = Array.isArray(data.items) ? data.items : []
    marketMeta.league = data.league || ''
    marketMeta.updatedAt = data.updatedAt || ''
    marketMeta.fromCache = Boolean(data.fromCache)
    marketMeta.stale = Boolean(data.stale)
    marketMeta.chaosPerDivine = Number(data.chaosPerDivine) || 0
    marketMeta.currencyRates = data.currencyRates && typeof data.currencyRates === 'object' ? data.currencyRates : null
    marketMeta.cnLeague = String(data.cnLeague || '')
    marketMeta.cnChaosPerDivine = Number(data.cnChaosPerDivine) || 0
    marketMeta.cnUpdatedAt = String(data.cnUpdatedAt || '')
    marketMeta.warnings = Array.isArray(data.warnings) ? data.warnings : []
    leaguesFallback.value = Boolean(data.leaguesFallback)
    hasLoadedMarket.value = true
    if (Array.isArray(data.leagues) && data.leagues.length) {
      ninjaLeagues.value = data.leagues
    }
    if (data.league && (!requestLeague || !selectedNinjaLeague.value || !ninjaLeagues.value.some((l) => l.id === selectedNinjaLeague.value))) {
      selectedNinjaLeague.value = data.league
    }
    maybeSyncAltCombosWithMarket(data)
    if (force) {
      const feedback = buildMarketRefreshFeedback(data, {
        ok: true,
        hasCachedData: hadExistingItems || baseItems.value.length > 0,
        sourceLabel: 'poe.ninja',
        timeText: formatTime(data.updatedAt)
      })
      ElMessage[feedback.type](feedback.message)
      if (feedback.cooldownSeconds > 0) {
        startCooldown(feedback.cooldownSeconds)
      }
    } else if (data.cooldownRemainingSec > 0) {
      startCooldown(data.cooldownRemainingSec)
    }
  } catch (error) {
    if (force) {
      await ensureMinLoadingDuration(startedAt)
    }
    if (isUnmounted) return
    const msg = formatValuableBasesError(error, '拉取 poe.ninja 底材行情失败')
    marketError.value = msg
    pageError.value = msg
    hasLoadedMarket.value = true
    if (force) {
      const feedback = buildMarketRefreshFeedback({}, {
        ok: false,
        hasCachedData: hadExistingItems,
        sourceLabel: 'poe.ninja',
        errorMessage: msg
      })
      ElMessage[feedback.type](feedback.message)
    }
  } finally {
    loadingMarket.value = false
  }
}

function retryLoadMarket() {
  void loadMarket({ force: true, clearLeagueOnFallback: true })
}

function onNinjaLeagueChange() {
  markValuableBasesInteraction()
  leaguesFallback.value = false
  void loadMarket({ force: false })
}

function maybeSyncAltCombosWithMarket(marketData) {
  if (!shouldRefreshAltCombosAfterMarket(altCurrencyPrices.value, marketData, { isInternational: isInternational.value })) return
  const sig = buildMarketRateSignature(marketData)
  if (!sig || sig === lastSyncedMarketRateSig) return
  lastSyncedMarketRateSig = sig
  void loadAltCombos()
}

async function loadAltCombos({ force = false } = {}) {
  if (force && refreshingAltPrices.value) return
  if (force && interactionTrackingReady) markValuableBasesInteraction()
  const reqSeq = ++altCombosRequestSeq
  const startedAt = Date.now()
  const hadExistingData = altCombos.value.length > 0
  loadingAltCombos.value = true
  if (force) refreshingAltPrices.value = true
  try {
    const payload = force
      ? { force: true, league: isInternational.value ? selectedNinjaLeague.value : authLeague.value }
      : undefined
    const res = await electronApi.valuableBases.listAltCombos(payload)
    if (force) {
      await ensureMinLoadingDuration(startedAt)
    }
    if (isUnmounted || reqSeq !== altCombosRequestSeq) return
    if (res?.success && res.data) {
      altCombos.value = res.data.items || []
      altCurrencyPrices.value = res.data.currencyPrices || altCurrencyPrices.value
      if (Array.isArray(res.data.categories)) {
        altCategories.value = res.data.categories
      }
      const meta = res.data.priceMeta && typeof res.data.priceMeta === 'object' ? res.data.priceMeta : null
      if (meta) {
        if (meta.updatedAt) altPriceMeta.updatedAt = String(meta.updatedAt)
        altPriceMeta.fromCache = Boolean(meta.fromCache)
        altPriceMeta.stale = Boolean(meta.stale)
      }
      if (force) {
        const feedback = buildMarketRefreshFeedback(meta || {}, {
          ok: true,
          hasCachedData: hadExistingData || altCombos.value.length > 0,
          sourceLabel: isInternational.value ? 'poe.ninja' : '国服价格库',
          timeText: formatTime(meta?.updatedAt || altPriceMeta.updatedAt)
        })
        ElMessage[feedback.type](feedback.message)
        if (feedback.cooldownSeconds > 0) {
          startAltCooldown(feedback.cooldownSeconds)
        }
      } else if (hasLoadedMarket.value) {
        maybeSyncAltCombosWithMarket({
          chaosPerDivine: marketMeta.chaosPerDivine,
          currencyRates: marketMeta.currencyRates
        })
      }
    } else if (res && !res.success) {
      const msg = formatValuableBasesError(res.error, '加载改造词缀组合失败')
      if (!pageError.value) pageError.value = msg
      if (force) {
        const feedback = buildMarketRefreshFeedback({}, {
          ok: false,
          hasCachedData: hadExistingData,
          errorMessage: msg
        })
        ElMessage[feedback.type](feedback.message)
      }
    }
  } catch (error) {
    if (force) {
      await ensureMinLoadingDuration(startedAt)
    }
    if (isUnmounted || reqSeq !== altCombosRequestSeq) return
    const msg = formatValuableBasesError(error, '加载改造词缀组合失败')
    if (!pageError.value) pageError.value = msg
    if (force) {
      const feedback = buildMarketRefreshFeedback({}, {
        ok: false,
        hasCachedData: hadExistingData,
        errorMessage: msg
      })
      ElMessage[feedback.type](feedback.message)
    }
  } finally {
    if (reqSeq === altCombosRequestSeq) {
      loadingAltCombos.value = false
    }
    if (force) {
      refreshingAltPrices.value = false
    }
  }
}

async function checkSingleBase(row) {
  markValuableBasesInteraction()
  const next = new Set(checkingBaseIds.value)
  next.add(row.id)
  checkingBaseIds.value = next
  delete baseQuoteErrors[row.id]
  try {
    const res = await electronApi.valuableBases.checkBasePrice({ entry: row, league: authLeague.value })
    if (!res?.success) {
      delete baseQuotes[row.id]
      const classified = classifyMarketQuoteError(res?.error, '核价失败')
      baseQuoteErrors[row.id] = classified
      ElMessage.warning(classified.message)
      return
    }
    baseQuotes[row.id] = res.data
    if (res.data?.sampleCount > 0) {
      ElMessage.success(`${row.displayNameCn} 本服实价：中位 ${formatQuotePrice(res.data)}`)
    } else if (res.data?.totalListings > 0) {
      ElMessage.info(`${row.displayNameCn}：共 ${res.data.totalListings} 条挂单，暂无有效标价`)
    } else {
      ElMessage.info(`${row.displayNameCn}：本服市集当前无在售挂单`)
    }
  } catch (error) {
    delete baseQuotes[row.id]
    const classified = classifyMarketQuoteError(error, '核价失败')
    baseQuoteErrors[row.id] = classified
    ElMessage.warning(classified.message)
  } finally {
    const after = new Set(checkingBaseIds.value)
    after.delete(row.id)
    checkingBaseIds.value = after
  }
}

async function checkSingleAltCombo(combo) {
  markValuableBasesInteraction()
  const next = new Set(checkingAltIds.value)
  next.add(combo.id)
  checkingAltIds.value = next
  delete altQuoteErrors[combo.id]
  try {
    const res = await electronApi.valuableBases.checkAltComboPrice({
      comboId: combo.id,
      rarityMode: altRarityMode.value,
      league: authLeague.value
    })
    if (!res?.success) {
      delete altQuotes[combo.id]
      const classified = classifyMarketQuoteError(res?.error, '核价失败')
      altQuoteErrors[combo.id] = classified
      ElMessage.warning(classified.message)
      return
    }
    altQuotes[combo.id] = res.data
    if (res.data?.sampleCount > 0) {
      ElMessage.success(`${combo.title} 本服实价：中位 ${formatQuotePrice(res.data)}`)
    } else if (res.data?.totalListings > 0) {
      ElMessage.info(`${combo.title}：共 ${res.data.totalListings} 条挂单，暂无有效标价`)
    } else {
      ElMessage.info(`${combo.title}：本服市集当前无在售挂单`)
    }
  } catch (error) {
    delete altQuotes[combo.id]
    const classified = classifyMarketQuoteError(error, '核价失败')
    altQuoteErrors[combo.id] = classified
    ElMessage.warning(classified.message)
  } finally {
    const after = new Set(checkingAltIds.value)
    after.delete(combo.id)
    checkingAltIds.value = after
  }
}

function onAltSelectionChange(rows) {
  selectedAltComboIds.value = (rows || []).map((r) => r.id)
}

async function startBatchCheck() {
  const targetIds = selectedAltComboIds.value.length
    ? [...selectedAltComboIds.value]
    : sortedAltCombos.value.map((item) => item.id)
  if (!targetIds.length) return
  markValuableBasesInteraction()

  batchProgress.running = true
  batchProgress.current = 0
  batchProgress.total = targetIds.length
  batchProgress.currentTitle = '准备核价队列…'
  batchProgress.waitSeconds = 0

  try {
    const res = await electronApi.valuableBases.batchCheckAltCombos({
      comboIds: targetIds,
      rarityMode: altRarityMode.value,
      league: authLeague.value
    })
    if (!res?.success) {
      ElMessage.warning(formatValuableBasesError(res?.error, '批量核价失败'))
      return
    }
    const data = res.data || {}
    for (const [id, quote] of Object.entries(data.results || {})) {
      altQuotes[id] = quote
      delete altQuoteErrors[id]
    }
    for (const [id, err] of Object.entries(data.errors || {})) {
      delete altQuotes[id]
      altQuoteErrors[id] = classifyMarketQuoteError(err, '核价失败')
    }
    if (data.cancelled) {
      ElMessage.info(`已取消批量核价（已完成 ${data.completed}/${data.total} 条）`)
    } else {
      const okCount = Object.keys(data.results || {}).length
      const errCount = Object.keys(data.errors || {}).length
      ElMessage.success(`批量核价完成：成功 ${okCount} 条${errCount ? `，失败 ${errCount} 条` : ''}`)
    }
  } catch (error) {
    ElMessage.warning(formatValuableBasesError(error, '批量核价失败'))
  } finally {
    batchProgress.running = false
    batchProgress.waitSeconds = 0
  }
}

async function cancelBatchCheck() {
  await electronApi.valuableBases.cancelBatchCheck()
}

function goCraftAltCombo(combo) {
  markValuableBasesInteraction()
  try {
    // 若用户侧边栏禁用了「制作」模块，先自动启用避免被路由守卫拦截
    if (!featureModulesStore.isEnabled('items') && featureModulesStore.isSupported('items')) {
      featureModulesStore.enable('items')
    }
    const result = applyAltComboToPresetStore(combo, presetStore, { serverId: serverState.value.serverId || currentServer.id })
    ElMessage.success(`已带入目标词缀至独立预设「${result.presetName}」（共 ${result.conditionCount} 条词缀）`)
    void router.push('/items')
  } catch (error) {
    ElMessage.error(error?.message || '无法带入改造目标词缀')
  }
}

async function deleteCustomCombo(combo) {
  try {
    await ElMessageBox.confirm(`确认删除自定义关注组合「${combo.title}」？`, '删除自定义组合', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消'
    })
  } catch {
    return
  }
  const res = await electronApi.valuableBases.deleteCustomAltCombo(combo.id)
  if (res?.success && res.data?.list) {
    altCombos.value = res.data.list.items || []
    ElMessage.success('已删除自定义组合')
  }
}

function onCustomComboSaved(payload) {
  markValuableBasesInteraction()
  if (payload?.list?.items) {
    altCombos.value = payload.list.items
  } else {
    void loadAltCombos()
  }
  ElMessage.success('已保存自定义关注组合')
}

onMounted(async () => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    bossSplitMediaQueryList = window.matchMedia(BOSS_SPLIT_MEDIA_QUERY)
    if (typeof bossSplitMediaQueryList.addEventListener === 'function') {
      bossSplitMediaQueryList.addEventListener('change', handleBossSplitMediaChange)
    } else if (typeof bossSplitMediaQueryList.addListener === 'function') {
      bossSplitMediaQueryList.addListener(handleBossSplitMediaChange)
    }
  }

  unsubscribeBatchProgress = electronApi.valuableBases.onBatchProgress((progress) => {
    if (!progress) return
    batchProgress.running = Boolean(progress.running)
    batchProgress.current = Number(progress.current) || 0
    batchProgress.total = Number(progress.total) || 0
    batchProgress.currentTitle = String(progress.currentTitle || '')
    batchProgress.waitSeconds = Number(progress.waitSeconds) || 0
    if (progress.lastResult?.id && progress.lastResult.quote) {
      altQuotes[progress.lastResult.id] = progress.lastResult.quote
      delete altQuoteErrors[progress.lastResult.id]
    }
    if (progress.lastError?.id && progress.lastError.error) {
      delete altQuotes[progress.lastError.id]
      altQuoteErrors[progress.lastError.id] = classifyMarketQuoteError(progress.lastError.error, '核价失败')
    }
  })

  await loadState()
  await Promise.all([
    loadMarket({ force: false }),
    loadAltCombos()
  ])
  interactionTrackingReady = true
})

onUnmounted(() => {
  isUnmounted = true
  if (bossSplitMediaQueryList) {
    if (typeof bossSplitMediaQueryList.removeEventListener === 'function') {
      bossSplitMediaQueryList.removeEventListener('change', handleBossSplitMediaChange)
    } else if (typeof bossSplitMediaQueryList.removeListener === 'function') {
      bossSplitMediaQueryList.removeListener(handleBossSplitMediaChange)
    }
    bossSplitMediaQueryList = null
  }
  if (cooldownTimer) clearInterval(cooldownTimer)
  if (altCooldownTimer) clearInterval(altCooldownTimer)
  unsubscribeBatchProgress?.()
})
</script>

<style scoped lang="less">
@media (min-width: 1161px) {
  .valuable-bases-page--boss-split {
    :deep(.primary-page__scroll) {
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow: hidden;
    }

    :deep(.primary-page__content) {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      padding: 16px 20px;
    }

    :deep(.primary-page__content > .el-alert) {
      flex: 0 0 auto;
      margin-bottom: 10px;
    }
  }
}

.heading-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.source-notice__body {
  margin-bottom: 8px;
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
}

.source-notice__action {
  margin-left: auto;
}

.toolbar-card {
  margin-bottom: 12px;
  border-color: var(--border-base);
  background: var(--bg-primary);

  :deep(.el-card__body) {
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
}

.market-status-row,
.alt-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.market-status-row__left,
.market-status-row__right,
.alt-toolbar__left,
.alt-toolbar__right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.toolbar-label {
  font-size: 12px;
  color: var(--text-secondary);
}

.league-select {
  width: 150px;
}

.compact-alert {
  padding: 6px 10px;
}

.filter-bar {
  display: flex;
  align-items: center;
  gap: 10px 14px;
  flex-wrap: wrap;
  padding-top: 8px;
  border-top: 1px solid var(--border-lighter, var(--border-base));
}

.search-input {
  width: 240px;
}

.filter-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.filter-group__label {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.compact-select {
  width: 126px;
}

.compact-select--wide {
  width: 170px;
}

@media (max-width: 900px) {
  .filter-bar { gap: 8px; }
  .compact-select { width: 104px; }
  .compact-select--wide { width: 136px; }
}

.custom-chaos-input {
  width: 96px;
}

.table-card {
  border-color: var(--border-base);
  background: var(--bg-primary);

  :deep(.el-card__body) {
    padding: 0;
  }
}

.vb-table {
  width: 100%;

  :deep(.el-table__cell) {
    padding: 8px 0;
  }

  :deep(.cell) {
    padding-left: 8px;
    padding-right: 8px;
    word-break: break-word;
  }

  :deep(.el-table-column--selection .cell) {
    padding-left: 6px;
    padding-right: 4px;
  }

  :deep(.vb-action-col .cell) {
    overflow: visible;
    text-overflow: clip;
  }

  :deep(th.is-sortable .cell) {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    white-space: nowrap;
    line-height: 1.25;
  }

  :deep(th.is-sortable.is-right .cell) {
    justify-content: flex-end;
    width: 100%;
  }

  :deep(th.is-sortable .caret-wrapper) {
    width: 14px;
    height: 20px;
    flex: 0 0 auto;
    margin-left: 1px;
  }

  :deep(th.is-sortable .sort-caret.ascending) {
    top: 0;
    left: 2px;
  }

  :deep(th.is-sortable .sort-caret.descending) {
    bottom: 0;
    left: 2px;
  }
}

.compact-action-btn {
  padding-left: 7px;
  padding-right: 7px;
}

@media (max-width: 1120px) {
  .valuable-bases-page {
    :deep(.primary-page__content) {
      padding: 12px 14px;
    }
  }

  .vb-table {
    :deep(.cell) {
      padding-left: 6px;
      padding-right: 6px;
    }

    :deep(.el-table-column--selection .cell) {
      padding-left: 4px;
      padding-right: 2px;
    }
  }

  .compact-action-btn {
    padding-left: 6px;
    padding-right: 6px;
  }
}

.table-empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 28px 16px;
  line-height: 1.5;
}

.table-empty-state__icon {
  font-size: 24px;
  margin-bottom: 2px;

  &.is-error {
    color: var(--el-color-danger);
  }

  &.is-warning {
    color: var(--el-color-warning);
  }
}

.table-empty-state__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.table-empty-state__desc {
  max-width: 560px;
  font-size: 12px;
  color: var(--text-secondary);
  text-align: center;
}

.table-empty-state__actions {
  margin-top: 6px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.base-name-cell {
  display: flex;
  align-items: center;
  gap: 10px;
}

.base-icon {
  width: 32px;
  height: 32px;
  object-fit: contain;
  flex: 0 0 auto;
  border-radius: 4px;
  background: var(--bg-secondary);
  padding: 2px;
}

.base-name-cell__text {
  min-width: 0;
}

.base-name-cell__main {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
}

.base-name-cell__sub {
  font-size: 11px;
  color: var(--text-secondary);
  line-height: 1.3;
}

.tag-stack {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;

  :deep(.el-tag) {
    max-width: 100%;
    height: auto;
    min-height: 20px;
    white-space: normal;
    line-height: 1.25;
    padding: 2px 6px;
  }
}

.ilvl-badge {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 12px;
  white-space: nowrap;
  flex-shrink: 0;
  background: var(--surface-2, var(--bg-secondary));
  border: 1px solid var(--border-base);
  color: var(--text-primary);
}

.price-cell,
.trend-cell,
.cost-cell,
.margin-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  line-height: 1.35;
}

.price-cell__head {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
  max-width: 100%;
}

.price-source-badge {
  display: inline-flex;
  align-items: center;
  padding: 0 4px;
  height: 16px;
  border-radius: 3px;
  font-size: 10px;
  line-height: 1;
  font-weight: 500;
  white-space: nowrap;
  flex-shrink: 0;
  border: 1px solid var(--border-base);
  color: var(--text-secondary);
  background: var(--bg-secondary);

  &.is-local {
    color: #10b981;
    border-color: color-mix(in srgb, #10b981 36%, var(--border-base));
    background: color-mix(in srgb, #10b981 10%, transparent);
  }

  &.is-crowdsourced {
    color: #3b82f6;
    border-color: color-mix(in srgb, #3b82f6 36%, var(--border-base));
    background: color-mix(in srgb, #3b82f6 10%, transparent);
  }

  &.is-ninja {
    color: var(--text-secondary);
    border-color: var(--border-base);
    background: var(--bg-secondary);
  }
}

.price-cell__primary {
  font-size: 13px;
  color: var(--text-primary);
}

.price-cell__sub,
.trend-cell__count,
.cost-cell__orbs {
  font-size: 11px;
  color: var(--text-secondary);
}

.trend-up {
  color: #34d399;
  font-weight: 600;
}

.trend-down {
  color: #f87171;
  font-weight: 600;
}

.market-quote-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  line-height: 1.3;
}

.quote-main {
  color: var(--text-primary);
  font-size: 12px;
}

.quote-sub {
  color: var(--text-secondary);
  font-size: 11px;
}

.quote-error-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
}

.quote-error-cell__head {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.quote-error {
  color: var(--el-color-danger);
  font-size: 11px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.pagination-wrap {
  display: flex;
  justify-content: flex-end;
  padding: 10px 14px;
  border-top: 1px solid var(--border-base);
}

.combo-item-cell {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.combo-base-icon-box {
  position: relative;
  width: 42px;
  height: 42px;
  flex: 0 0 42px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--bg-secondary) 86%, var(--surface-2, var(--bg-tertiary)));
  border: 1px solid color-mix(in srgb, var(--border-base) 85%, transparent);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  color: var(--text-secondary);

  &.is-fallback {
    border-style: dashed;
    border-color: color-mix(in srgb, var(--border-base) 75%, transparent);
  }
}

.combo-base-icon-box__img {
  width: 100%;
  height: 100%;
  padding: 3px;
  box-sizing: border-box;
  object-fit: contain;
  object-position: center;
  display: block;
  opacity: 0;
  transition: opacity 0.16s ease;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.28));

  &.is-loaded {
    opacity: 1;
  }
}

.combo-base-icon-box__placeholder {
  position: absolute;
  width: 20px;
  height: 20px;
  opacity: 0.48;
  pointer-events: none;
}

:global(html.app-light-theme) .combo-base-icon-box {
  background: color-mix(in srgb, var(--surface-2) 92%, var(--border-lighter));
  border-color: color-mix(in srgb, var(--border-base) 78%, transparent);
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.04);
}

:global(html.app-light-theme) .combo-base-icon-box__img {
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.18));
}

@media (max-width: 1120px) {
  .combo-item-cell {
    gap: 8px;
  }

  .combo-base-icon-box {
    width: 36px;
    height: 36px;
    flex-basis: 36px;
    border-radius: 6px;
  }

  .combo-base-icon-box__placeholder {
    width: 18px;
    height: 18px;
  }
}

@media (max-width: 900px) {
  .combo-item-cell {
    align-items: flex-start;
    gap: 6px;
  }

  .combo-base-icon-box {
    width: 30px;
    height: 30px;
    flex-basis: 30px;
    margin-top: 2px;
  }

  .combo-base-icon-box__placeholder {
    width: 15px;
    height: 15px;
  }
}

.combo-title-cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1 1 auto;
}

.combo-title-cell__head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  font-size: 13px;
  color: var(--text-primary);
}

.combo-title-cell__base {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  font-size: 12px;
  color: var(--text-secondary);
}

.combo-title-cell__note {
  font-size: 11px;
  color: var(--text-secondary);
  line-height: 1.35;
}

.target-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.target-chip {
  display: flex;
  align-items: flex-start;
  gap: 6px;

  :deep(.el-tag) {
    flex: 0 0 auto;
    white-space: nowrap;
  }
}

.target-chip__text {
  font-size: 12px;
  color: var(--text-primary);
  white-space: pre-line;
  line-height: 1.35;
  min-width: 0;
}

.margin-cell.is-profit {
  color: #34d399;
}

.margin-cell.is-loss {
  color: #f87171;
}

.row-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  justify-content: flex-end;

  :deep(.el-button + .el-button) {
    margin-left: 0;
  }
}

.currency-ref {
  font-size: 12px;
}

.batch-progress {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--border-base);
}

.batch-progress__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-secondary);
}

.rate-wait-pill {
  padding: 2px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, #f59e0b 18%, transparent);
  color: #f59e0b;
  font-size: 11px;
}

.muted {
  color: var(--text-secondary);
  font-size: 12px;
}

.mono-num {
  font-variant-numeric: tabular-nums;
}
</style>
