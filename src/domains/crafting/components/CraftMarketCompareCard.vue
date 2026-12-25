<template>
  <el-card class="market-compare-card" shadow="never">
    <template #header>
      <div class="compare-header">
        <div class="compare-title-wrap">
          <b class="compare-title">买成品 vs 自己做 · 成本与风险决策</b>
          <span class="instant-badge" title="官方市集固定过滤 status='instant' (securable)，仅统计异步商人可立即购买一口价挂单">
            仅可立即购买（一口价）
          </span>
          <span class="scope-badge" :class="{ 'is-relaxed': !optimizerStore.marketExactBase }">
            {{ optimizerStore.marketExactBase ? '严格同底材' : `同装备类别 · ${currentClassLabel}` }}
          </span>
          <el-tooltip
            v-if="optimizerStore.valueMode"
            content="性价比模式已开启：市集查价已同步放宽为不限词缀 T 级下限，并按推荐底材物品等级检索"
            placement="top"
            :show-after="120"
          >
            <span class="scope-badge" data-testid="market-value-mode-badge">
              性价比 · 不限 T 级{{ valueModeMarketIlvlSuffix }}
            </span>
          </el-tooltip>
          <span
            v-if="optimizerStore.isPracticalMarketActive"
            class="practical-badge"
            data-testid="market-practical-badge"
          >
            {{ practicalActiveBadgeText }}
          </span>
        </div>

        <div class="compare-header-actions">
          <el-button
            v-if="optimizerStore.isPracticalMarketActive && optimizerStore.hasActiveTargets"
            size="small"
            text
            type="primary"
            :disabled="optimizerStore.marketLoading"
            data-testid="market-restore-full-btn"
            @click="optimizerStore.restoreFullMarketQuery()"
          >
            恢复完整条件
          </el-button>
          <el-button
            v-if="!optimizerStore.marketExactBase && optimizerStore.hasActiveTargets"
            size="small"
            text
            type="primary"
            :disabled="optimizerStore.marketLoading"
            @click="optimizerStore.restoreExactBaseMarket()"
          >
            切回严格同底材
          </el-button>
          <el-button
            v-else-if="optimizerStore.marketExactBase && optimizerStore.hasActiveTargets && quote?.quoteStatus === 'ok'"
            size="small"
            text
            :disabled="optimizerStore.marketLoading"
            @click="optimizerStore.relaxMarketToClass()"
          >
            切换同装备类别
          </el-button>
          <el-button
            size="small"
            plain
            :loading="optimizerStore.marketLoading"
            :disabled="!optimizerStore.hasActiveTargets"
            @click="optimizerStore.quoteFinishedMarket()"
          >
            重查市集一口价
          </el-button>
        </div>
      </div>
    </template>

    <div class="compare-grid">
      <!-- Left: Official Trade Instant-Buyout Finished Quote -->
      <section class="compare-pane market-pane">
        <div class="pane-head">
          <span class="pane-label">官方市集 · 同门槛成品一口价</span>
          <small v-if="quote?.league" class="pane-meta">{{ quote.league }}</small>
        </div>

        <div v-if="optimizerStore.marketLoading" class="pane-loading">
          <el-skeleton :rows="3" animated />
        </div>

        <template v-else-if="quote?.quoteStatus === 'ok' && (Number(quote.referenceChaos) > 0 || Number(quote.referenceDivine) > 0)">
          <div class="hero-price-row">
            <div class="hero-price-main">
              <strong class="price-primary">{{ formattedMarketPrimary }}</strong>
              <span v-if="formattedMarketSecondary" class="price-secondary">{{ formattedMarketSecondary }}</span>
            </div>
            <span class="anchor-hint">
              {{ quote?.statusMode === 'any' ? '卖家去重 · 低位稳健锚点' : '最低可直购价（异步金币秒买）' }}
            </span>
          </div>

          <div class="market-stats-strip">
            <span>匹配一口价挂单：<b>{{ quote.matchedTotal }}</b> 单</span>
            <span>参考独立样本：<b>{{ quote.sampleCount || quote.listings?.length || 0 }}</b> 单</span>
          </div>

          <div
            v-if="practicalSelfAddNote"
            class="market-neutral-notice"
            data-testid="market-practical-note"
          >
            <span class="notice-tag">实用比价</span>
            <span class="notice-text">{{ practicalSelfAddNote }}</span>
          </div>

          <div
            v-if="specialBaseNoticeText"
            class="market-neutral-notice is-special-base"
            data-testid="market-special-base-notice"
          >
            <span class="notice-tag">异底材提示</span>
            <span class="notice-text">{{ specialBaseNoticeText }}</span>
          </div>

          <div class="market-actions-row">
            <el-button
              v-if="quote.tradeUrl"
              size="small"
              type="primary"
              plain
              @click="handleOpenTrade(quote.tradeUrl)"
            >
              打开官方市集查看
            </el-button>
            <el-button
              v-if="quote.listings?.length"
              size="small"
              text
              @click="listingsExpanded = !listingsExpanded"
            >
              {{ listingsExpanded ? '收起一口价挂单明细' : `查看前 ${quote.listings.length} 单一口价明细` }}
            </el-button>
          </div>

          <div v-if="listingsExpanded && quote.listings?.length" class="listings-preview">
            <div
              v-for="(item, idx) in quote.listings"
              :key="item.id || idx"
              class="listing-item"
            >
              <div class="listing-top">
                <span class="listing-rank">#{{ idx + 1 }}</span>
                <strong class="listing-price">
                  {{ formatListingRawPrice(item) }}
                </strong>
                <small v-if="item.chaosValue > 0" class="listing-chaos">
                  ≈ {{ formatChaosAmount(item.chaosValue) }}
                </small>
                <span v-if="item.accountName" class="listing-seller">@{{ item.accountName }}</span>
                <small v-if="item.indexedAt" class="listing-time">{{ formatIndexedTime(item.indexedAt) }}</small>
              </div>
              <div v-if="listingSummaryLines(item).length" class="listing-mods">
                <span
                  v-for="(line, lIdx) in listingSummaryLines(item).slice(0, 6)"
                  :key="lIdx"
                  class="listing-mod-chip"
                  :title="line"
                >
                  {{ line }}
                </span>
              </div>
            </div>
          </div>
        </template>

        <div v-else-if="quote?.quoteStatus === 'empty'" class="empty-market-box">
          <template v-if="quote.exactBase !== false">
            <div class="empty-market-title">
              当前「严格同底材」下为 <b>0</b> 单可立即购买挂单
            </div>
            <p class="empty-market-desc">
              稀有高阶成品可能在其他同部位底材上有现成一口价在售，可一键放宽至同装备类别获取市场锚点。
            </p>
            <div class="empty-market-actions">
              <el-button
                size="small"
                type="warning"
                plain
                :loading="optimizerStore.marketLoading"
                @click="optimizerStore.relaxMarketToClass()"
              >
                放宽至同装备类别重查
              </el-button>
              <el-button
                v-if="optimizerStore.canUsePracticalMarketCompare && !optimizerStore.isPracticalMarketActive"
                size="small"
                type="primary"
                plain
                :loading="optimizerStore.marketLoading"
                data-testid="market-practical-compare-btn"
                @click="optimizerStore.quotePracticalMarket()"
              >
                {{ practicalActionLabel }}
              </el-button>
              <el-button
                v-if="quote.tradeUrl"
                size="small"
                plain
                @click="handleOpenTrade(quote.tradeUrl)"
              >
                打开官方市集查看
              </el-button>
            </div>
          </template>
          <template v-else>
            <div class="empty-market-title">
              放宽至「同装备类别（{{ currentClassLabel }}）」后仍为 <b>0</b> 单一口价在售
            </div>
            <p class="empty-market-desc">
              当前赛季暂无满足全部勾选词缀与 T 级门槛的可立即购买成品，建议参考右侧最优自制方案与底材盈亏平衡阈值。
            </p>
            <div class="empty-market-actions">
              <el-button
                v-if="optimizerStore.canUsePracticalMarketCompare && !optimizerStore.isPracticalMarketActive"
                size="small"
                type="primary"
                plain
                :loading="optimizerStore.marketLoading"
                data-testid="market-practical-compare-btn"
                @click="optimizerStore.quotePracticalMarket()"
              >
                {{ practicalActionLabel }}
              </el-button>
              <el-button size="small" plain @click="optimizerStore.restoreExactBaseMarket()">
                切回严格同底材
              </el-button>
              <el-button
                v-if="quote.tradeUrl"
                size="small"
                plain
                @click="handleOpenTrade(quote.tradeUrl)"
              >
                打开官方市集查看
              </el-button>
            </div>
          </template>
        </div>

        <div v-else-if="quote && ['auth_required', 'rate_limited', 'error'].includes(quote.quoteStatus)" class="degraded-market-box">
          <div class="degraded-head">
            <el-tag size="small" :type="quote.quoteStatus === 'rate_limited' ? 'warning' : 'info'">
              {{ statusTagText(quote.quoteStatus) }}
            </el-tag>
            <span>{{ quote.message || '未能拉取市集一口价，不影响本地最优路径求解' }}</span>
          </div>
          <div class="empty-market-actions">
            <el-button size="small" plain @click="optimizerStore.quoteFinishedMarket()">重试查询</el-button>
            <el-button
              v-if="quote.tradeUrl"
              size="small"
              type="primary"
              plain
              @click="handleOpenTrade(quote.tradeUrl)"
            >
              打开官方市集查看
            </el-button>
          </div>
        </div>

        <div v-else class="idle-market-box">
          <span>粘贴成品装备或选定目标词缀后，将在此自动查询官方市集「仅可立即购买」同款参考价。</span>
        </div>

        <!-- On-demand lightweight pool filter degradation notice (renders only when warnings exist) -->
        <el-tooltip
          v-if="poolFilterWarningSummary"
          placement="top"
          :show-after="120"
          :disabled="!poolFilterWarningLines.length"
        >
          <template #content>
            <div class="pool-warnings-tooltip-list">
              <div v-for="(line, wIdx) in poolFilterWarningLines" :key="wIdx" class="pool-warnings-tooltip-item">
                {{ poolFilterWarningLines.length > 1 ? `${wIdx + 1}. ${line}` : line }}
              </div>
            </div>
          </template>
          <div
            class="pool-warnings-strip"
            data-testid="market-pool-warnings"
          >
            <span class="pool-warn-dot" aria-hidden="true">!</span>
            <span class="pool-warn-text">{{ poolFilterWarningSummary }}</span>
          </div>
        </el-tooltip>
      </section>

      <!-- Right: Top-1 Optimal Self-Craft Cost & Risk Metrics -->
      <section class="compare-pane craft-pane">
        <div class="pane-head">
          <div class="pane-head-left">
            <span class="pane-label">最优自制成本分布</span>
            <span v-if="topPlan?.summaryTag" class="plan-summary-chip">
              {{ cleanCraftDisplayText(topPlan.summaryTag) }}
            </span>
          </div>
          <small v-if="optimizerStore.planRunning" class="pane-meta is-running">
            {{ optimizerStore.planPhase === 'quick' ? '快速评估中...' : '蒙特卡洛精算收敛中...' }}
          </small>
          <small v-else-if="topPlan?.stages?.length" class="pane-meta">
            共 {{ topPlan.stages.length }} 步阶段路线
          </small>
        </div>

        <template v-if="topPlan">
          <div class="craft-metrics-grid">
            <div class="metric-tile is-expected">
              <small>期望均价 (Expected)</small>
              <strong>{{ formatPrimaryPrice(topPlan.expectedChaos, dcRate) }}</strong>
              <span>{{ formatChaosAmount(topPlan.expectedChaos) }}</span>
            </div>

            <div class="metric-tile">
              <small>P50 中位价 (50%完工)</small>
              <strong>{{ formatPrimaryPrice(topPlan.p50Chaos ?? topPlan.expectedChaos, dcRate) }}</strong>
              <span>{{ formatChaosAmount(topPlan.p50Chaos ?? topPlan.expectedChaos) }}</span>
            </div>

            <div class="metric-tile" :class="{ 'is-high-variance': isP90HighRisk }">
              <small>P90 黑脸保底价 (90%上限)</small>
              <strong>{{ formatPrimaryPrice(topPlan.p90Chaos ?? topPlan.expectedChaos, dcRate) }}</strong>
              <span>{{ formatChaosAmount(topPlan.p90Chaos ?? topPlan.expectedChaos) }}</span>
            </div>
          </div>

          <div class="cost-breakdown-strip">
            <span>起手胚子：<b>{{ formatStartingVariantLabel(topPlan.startingVariant) }}</b></span>
            <span>
              底材 {{ formatPrimaryPrice(topPlan.baseCostChaos || 0, dcRate) }}
              + 耗材 {{ formatPrimaryPrice(topPlan.craftCostChaos ?? topPlan.expectedChaos, dcRate) }}
            </span>
          </div>
        </template>

        <div v-else-if="optimizerStore.planRunning" class="pane-loading">
          <el-skeleton :rows="3" animated />
        </div>

        <div v-else-if="optimizerStore.planStatus === 'error'" class="idle-market-box is-diagnostic">
          <span>{{ optimizerStore.planError || '当前目标配置未通过试算校验，请先调整左侧目标条件后重新试算。' }}</span>
        </div>

        <div v-else-if="optimizerStore.planStatus === 'unpriced'" class="idle-market-box is-diagnostic">
          <span>缺少关键耗材行情（{{ optimizerStore.planMissingPriceLabels.slice(0, 4).join('、') || '部分通货/耗材' }}），请先在「行情与覆盖」补全或刷新单价。</span>
        </div>

        <div v-else-if="optimizerStore.planStatus === 'empty'" class="idle-market-box is-diagnostic">
          <span>当前词缀与约束下未找到可行自制路径，可放宽部分词缀 T 级门槛或切回「自动寻优起手变体」后重算。</span>
        </div>

        <div v-else class="idle-market-box">
          <span>启动试算后将在此并排展示最优路径的期望成本、P50 中位花费与 P90 黑脸保底预算。</span>
        </div>
      </section>
    </div>

    <!-- Bottom Full-Width Smart Decision Verdict Banner -->
    <div class="verdict-banner" :class="`tone-${verdict.tone}`">
      <div class="verdict-main">
        <span class="verdict-badge">{{ verdict.badge }}</span>
        <div class="verdict-copy">
          <strong class="verdict-title">{{ verdict.title }}</strong>
          <p class="verdict-summary">{{ verdict.summary }}</p>
        </div>
      </div>

      <div
        v-if="verdict.showBreakEvenFallback && topPlan?.breakEvenNotes?.length"
        class="verdict-breakeven-pills"
      >
        <span
          v-for="(note, idx) in topPlan.breakEvenNotes"
          :key="idx"
          class="breakeven-pill"
          :title="note.explanation"
        >
          {{ note.label }}：<b>≤ {{ formatCurrencyDual(note.thresholdChaos, dcRate) }}</b>
        </span>
      </div>
    </div>
  </el-card>
</template>

<script setup>
import { computed, ref } from 'vue'
import { formatMarketListingSummaryLine, openOfficialTradeUrl, useCraftOptimizerStore } from '../craftOptimizerStore.js'
import {
  cleanCraftDisplayText,
  formatChaosAmount,
  formatCurrencyDual,
  formatDivineAmount,
  formatPrimaryPrice,
  formatStartingVariantLabel,
  itemClassLabel
} from './craftLabels.js'

const optimizerStore = useCraftOptimizerStore()
const listingsExpanded = ref(false)

const quote = computed(() => optimizerStore.marketQuote)
const topPlan = computed(() => optimizerStore.topPlan)
const dcRate = computed(() => optimizerStore.dcRate)
const verdict = computed(() => optimizerStore.marketVerdict)
const currentClassLabel = computed(() => itemClassLabel(optimizerStore.draft.itemClass))
const valueModeMarketIlvlSuffix = computed(() => {
  const qIlvl = Number(quote.value?.valueModeQuery?.itemLevel)
  const pIlvl = Number(topPlan.value?.recommendedItemLevel)
  const ilvl = qIlvl > 0 ? qIlvl : (pIlvl > 0 ? pIlvl : Number(optimizerStore.draft.itemLevel))
  return ilvl > 0 ? ` · iLvl ≥ ${Math.trunc(ilvl)}` : ''
})

const practicalActionLabel = computed(() => {
  const hasCraft = optimizerStore.hasPracticalCraftedTargets
  const hasEld = optimizerStore.hasPracticalEldritchTargets
  if (hasCraft && hasEld) return '忽略工艺/古灵重查实用价'
  if (hasEld) return '忽略古灵隐式重查实用价'
  return '忽略工艺词缀重查实用价'
})

const practicalActiveBadgeText = computed(() => {
  const rel = quote.value?.practicalRelaxation
  const hasCraft = rel ? (Number(rel.omittedCraftedCount) || 0) > 0 : optimizerStore.marketPracticalMode.ignoreCrafted
  const hasEld = rel ? (Number(rel.omittedEldritchCount) || 0) > 0 : optimizerStore.marketPracticalMode.ignoreEldritch
  if (hasCraft && hasEld) return '实用比价 · 已忽略工艺与古灵'
  if (hasEld) return '实用比价 · 已忽略古灵隐式'
  return '实用比价 · 已忽略工艺词缀'
})

const practicalSelfAddNote = computed(() => {
  if (!optimizerStore.isPracticalMarketActive) return ''
  const rel = quote.value?.practicalRelaxation
  const hasCraft = rel ? (Number(rel.omittedCraftedCount) || 0) > 0 : optimizerStore.marketPracticalMode.ignoreCrafted
  const hasEld = rel ? (Number(rel.omittedEldritchCount) || 0) > 0 : optimizerStore.marketPracticalMode.ignoreEldritch
  const parts = []
  if (hasCraft) parts.push('工艺台词缀')
  if (hasEld) parts.push('防具古灵隐式')
  if (!parts.length) return ''
  const addChaos = Number(optimizerStore.practicalSelfAddChaos) || 0
  const costText = addChaos > 0
    ? `，购入后预计另需自补约 ${formatPrimaryPrice(addChaos, dcRate.value)}`
    : '，购入后需自行补齐对应工艺/古灵基底'
  return `已忽略可自补的${parts.join('与')}${costText}`
})

const specialBaseNoticeText = computed(() => (
  optimizerStore.specialBaseRelaxedNotice?.notice || ''
))

const poolFilterWarnings = computed(() => (
  Array.isArray(quote.value?.poolFilterWarnings)
    ? quote.value.poolFilterWarnings.filter(Boolean)
    : []
))

const poolFilterWarningLines = computed(() => (
  poolFilterWarnings.value
    .map((w) => (typeof w === 'string' ? w : String(w?.message || '')))
    .filter(Boolean)
))

const poolFilterWarningSummary = computed(() => {
  const list = poolFilterWarningLines.value
  if (!list.length) return ''
  const firstMsg = list[0]
  return list.length > 1
    ? `市集池筛选近似提示（共 ${list.length} 项，悬浮查看全部）：${firstMsg}`
    : `市集池筛选近似提示：${firstMsg}`
})

const formattedMarketPrimary = computed(() => {
  const q = quote.value
  const hasChaos = Number(q?.referenceChaos) > 0
  const hasDivine = Number(q?.referenceDivine) > 0
  if (!q || (!hasChaos && !hasDivine)) return '—'
  if (hasDivine && (!hasChaos || Number(q.referenceDivine) >= 0.5)) {
    return formatDivineAmount(q.referenceDivine)
  }
  return formatPrimaryPrice(q.referenceChaos, dcRate.value)
})

const formattedMarketSecondary = computed(() => {
  const q = quote.value
  const hasChaos = Number(q?.referenceChaos) > 0
  const hasDivine = Number(q?.referenceDivine) > 0
  if (!q || !hasChaos) return ''
  const div = hasDivine ? Number(q.referenceDivine) : (dcRate.value > 0 ? Number(q.referenceChaos) / dcRate.value : 0)
  if (div >= 0.5) return `≈ ${formatChaosAmount(q.referenceChaos)}`
  return div > 0 ? `≈ ${div.toFixed(2)} D` : ''
})

const isP90HighRisk = computed(() => (
  verdict.value?.kind === 'craft_risky'
  || (topPlan.value && Number(topPlan.value.p90Chaos) > Number(topPlan.value.expectedChaos) * 2.1)
))

function listingSummaryLines(item) {
  if (!Array.isArray(item?.summaryLines)) return []
  return item.summaryLines.map(formatMarketListingSummaryLine).filter(Boolean)
}

function formatListingRawPrice(item) {
  if (!item) return '—'
  const unitMap = {
    divine: 'D',
    chaos: 'C',
    exalted: 'Ex',
    mirror: '镜'
  }
  const rawCurr = String(item.priceCurrency || '').toLowerCase()
  const unit = unitMap[rawCurr] || item.priceCurrency || 'C'
  if (item.priceAmount != null && item.priceAmount !== '') {
    return `${item.priceAmount} ${unit}`
  }
  return formatChaosAmount(item.chaosValue)
}

function formatIndexedTime(raw) {
  if (!raw) return ''
  const ts = Date.parse(raw)
  if (!Number.isFinite(ts)) return String(raw)
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60000))
  if (diffMin < 1) return '刚刚'
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHr = Math.round(diffMin / 60)
  if (diffHr < 24) return `${diffHr} 小时前`
  return `${Math.round(diffHr / 24)} 天前`
}

function statusTagText(status) {
  return ({
    auth_required: '未登录市集',
    rate_limited: '请求限流保护',
    error: '市集暂不可用'
  })[status] || status
}

async function handleOpenTrade(url) {
  try {
    await openOfficialTradeUrl(url)
  } catch (error) {
    ElMessage.warning(error?.message || '无法打开官方市集链接')
  }
}
</script>

<style scoped lang="less">
.market-compare-card {
  border-color: var(--border-base);
  background: var(--surface-1);
  :deep(.el-card__header) { padding: 10px 14px; }
  :deep(.el-card__body) { padding: 12px 14px; display: grid; gap: 12px; }
}

.compare-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.compare-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.compare-title {
  font-size: 14px;
  color: var(--text-primary);
}

.instant-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--brand-color);
  background: var(--el-color-primary-light-9);
  border: 1px solid var(--el-color-primary-light-5);
}

.scope-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--text-regular);
  background: var(--el-fill-color-light);
  border: 1px solid var(--border-lighter);
  &.is-relaxed {
    color: var(--el-color-warning);
    background: var(--el-color-warning-light-9);
    border-color: var(--el-color-warning-light-5);
  }
}

.practical-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 500;
  color: var(--brand-color);
  background: var(--el-color-primary-light-9);
  border: 1px solid var(--el-color-primary-light-7);
}

.market-neutral-notice {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 6px 9px;
  border-radius: 5px;
  border: 1px solid var(--border-base);
  background: var(--el-fill-color-extra-light);
  color: var(--text-regular);
  font-size: 11.5px;
  line-height: 1.45;
  &.is-special-base {
    border-color: var(--el-color-warning-light-5);
    background: var(--el-color-warning-light-9);
    color: var(--text-primary);
    .notice-tag {
      color: var(--el-color-warning);
      background: var(--surface-1);
      border-color: var(--el-color-warning-light-5);
    }
  }
}

.notice-tag {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.6;
  color: var(--text-regular);
  background: var(--el-fill-color-light);
  border: 1px solid var(--border-base);
}

.notice-text {
  min-width: 0;
  word-break: break-word;
}

.compare-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.compare-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.compare-pane {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: 6px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-2);
}

.pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.pane-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.plan-summary-chip {
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--text-regular);
  background: var(--el-fill-color-light);
  border: 1px solid var(--border-lighter);
}

.pane-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-regular);
}

.pane-meta {
  font-size: 11px;
  color: var(--text-secondary);
  &.is-running { color: var(--brand-color); font-weight: 600; }
}

.hero-price-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.hero-price-main {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.price-primary {
  font-size: 22px;
  font-weight: 700;
  font-family: var(--font-numeric);
  color: var(--brand-color);
}

.price-secondary {
  font-size: 13px;
  font-family: var(--font-numeric);
  color: var(--text-secondary);
}

.anchor-hint {
  font-size: 11px;
  color: var(--text-secondary);
}

.market-stats-strip,
.cost-breakdown-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 6px 9px;
  border-radius: 5px;
  background: var(--el-fill-color-extra-light);
  font-size: 12px;
  color: var(--text-regular);
  b {
    color: var(--text-primary);
    font-family: var(--font-numeric);
  }
}

.market-actions-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.listings-preview {
  display: grid;
  gap: 6px;
  padding-top: 4px;
  border-top: 1px dashed var(--border-base);
}

.listing-item {
  display: grid;
  gap: 4px;
  padding: 6px 8px;
  border-radius: 4px;
  background: var(--surface-1);
  border: 1px solid var(--border-lighter);
  font-size: 12px;
}

.listing-top {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.listing-rank {
  font-family: var(--font-numeric);
  font-size: 11px;
  color: var(--text-secondary);
}

.listing-price {
  font-family: var(--font-numeric);
  color: var(--brand-color);
}

.listing-chaos,
.listing-time {
  font-family: var(--font-numeric);
  color: var(--text-secondary);
  font-size: 11px;
}

.listing-seller {
  color: var(--text-regular);
  font-size: 11px;
  margin-left: auto;
}

.listing-mods {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.listing-mod-chip {
  padding: 1px 6px;
  border-radius: 3px;
  background: var(--el-fill-color-light);
  color: var(--text-regular);
  font-size: 11px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.empty-market-box,
.degraded-market-box {
  display: grid;
  gap: 6px;
  padding: 10px;
  border-radius: 5px;
  border: 1px solid var(--el-color-warning-light-5);
  background: var(--el-color-warning-light-9);
}

.degraded-market-box {
  border-color: var(--border-base);
  background: var(--el-fill-color-extra-light);
}

.degraded-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-regular);
}

.empty-market-title {
  font-size: 13px;
  color: var(--text-primary);
  b { font-family: var(--font-numeric); color: var(--el-color-warning); }
}

.empty-market-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-regular);
}

.empty-market-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.idle-market-box {
  display: flex;
  align-items: center;
  min-height: 84px;
  padding: 10px;
  border-radius: 5px;
  background: var(--el-fill-color-extra-light);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.55;
}

.craft-metrics-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.metric-tile {
  display: grid;
  gap: 2px;
  padding: 8px 10px;
  border-radius: 5px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-1);
  small {
    font-size: 11px;
    color: var(--text-secondary);
  }
  strong {
    font-size: 16px;
    font-family: var(--font-numeric);
    color: var(--text-primary);
  }
  span {
    font-size: 11px;
    font-family: var(--font-numeric);
    color: var(--text-secondary);
  }
  &.is-expected {
    border-color: var(--el-color-primary-light-5);
    background: var(--el-color-primary-light-9);
    strong { color: var(--brand-color); }
  }
  &.is-high-variance {
    border-color: var(--el-color-warning-light-5);
    strong { color: var(--el-color-warning); }
  }
}

.verdict-banner {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--el-fill-color-light);

  &.tone-success {
    border-color: var(--el-color-success-light-5);
    background: var(--el-color-success-light-9);
    .verdict-badge { background: var(--el-color-success); color: #fff; }
  }
  &.tone-warning {
    border-color: var(--el-color-warning-light-5);
    background: var(--el-color-warning-light-9);
    .verdict-badge { background: var(--el-color-warning); color: #fff; }
  }
  &.tone-danger {
    border-color: var(--el-color-danger-light-5);
    background: var(--el-color-danger-light-9);
    .verdict-badge { background: var(--el-color-danger); color: #fff; }
  }
  &.tone-primary {
    border-color: var(--el-color-info-light-5);
    background: var(--el-color-info-light-9);
    .verdict-badge { background: var(--el-color-info); color: #fff; }
  }
  &.tone-info {
    border-color: var(--border-base);
    background: var(--el-fill-color-light);
    .verdict-badge { background: var(--el-fill-color-darker); color: var(--text-primary); }
  }
}

.verdict-main {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.verdict-badge {
  flex-shrink: 0;
  padding: 3px 8px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.4;
}

.verdict-copy {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.verdict-title {
  font-size: 13px;
  color: var(--text-primary);
  line-height: 1.45;
}

.verdict-summary {
  margin: 0;
  font-size: 12px;
  color: var(--text-regular);
  line-height: 1.5;
}

.verdict-breakeven-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 4px;
}

.breakeven-pill {
  padding: 3px 8px;
  border-radius: 4px;
  font-size: 11px;
  background: var(--surface-1);
  border: 1px solid var(--border-base);
  color: var(--text-regular);
  b {
    color: var(--brand-color);
    font-family: var(--font-numeric);
  }
}

.pool-warnings-strip {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 6px 9px;
  border-radius: 5px;
  border: 1px solid var(--el-color-warning-light-5);
  background: var(--el-color-warning-light-9);
  color: var(--text-primary);
  font-size: 11.5px;
  line-height: 1.45;
  cursor: help;
}

.pool-warn-dot {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  margin-top: 1px;
  border-radius: 50%;
  background: var(--el-color-warning);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
}

.pool-warn-text {
  min-width: 0;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  white-space: normal;
  word-break: break-word;
}

.pool-warnings-tooltip-list {
  max-width: 420px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  line-height: 1.45;
  font-size: 12px;
}

@media (max-width: 980px) {
  .compare-grid {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 560px) {
  .craft-metrics-grid {
    grid-template-columns: 1fr;
  }
  .verdict-main {
    flex-direction: column;
  }
}
</style>
