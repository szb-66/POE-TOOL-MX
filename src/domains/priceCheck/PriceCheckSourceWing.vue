<template>
  <aside
    class="source-wing"
    :class="[`is-side-${props.side}`]"
    aria-label="物品来源与 Boss 利润"
  >
    <header class="source-wing-head">
      <div class="source-wing-head__title">
        <strong>来源与 Boss 利润</strong>
        <span v-if="matchCountLabel" class="source-wing-head__count">{{ matchCountLabel }}</span>
      </div>
      <div class="source-wing-head__actions">
        <label
          class="source-wing-auto-toggle"
          :title="props.autoExpand ? '已开启：查价命中限定掉落时自动展开侧翼' : '点击开启：查价命中限定掉落时自动展开侧翼'"
        >
          <input
            type="checkbox"
            :checked="props.autoExpand"
            @change="emit('toggle-auto-expand', $event.target.checked)"
          >
          <span>自动展开</span>
        </label>
        <button
          type="button"
          class="source-wing-close"
          aria-label="收起侧边来源面板"
          title="收起"
          @click="emit('close')"
        >×</button>
      </div>
    </header>

    <div v-if="contextStripText" class="source-wing-meta">
      <span class="source-wing-meta__text">{{ contextStripText }}</span>
      <span v-if="props.itemSource?.bossProfitContext?.catalogStale" class="source-wing-meta__tag">旧缓存</span>
    </div>

    <div class="source-wing-body">
      <article
        v-for="entry in evaluatedMatches"
        :key="`${entry.variantId}:${entry.itemKey}`"
        class="boss-card"
      >
        <div class="boss-card-head">
          <div class="boss-card-head__name">
            <strong>{{ entry.bossNameCn }}</strong>
            <span class="boss-diff-pill" :class="entry.difficulty === 'uber' ? 'is-uber' : 'is-normal'">
              {{ entry.variantLabelCn }}
            </span>
          </div>
          <span
            v-if="entry.dropRateText"
            class="boss-rate-pill"
            :title="entry.isManualRate ? '使用本地自定义掉率' : '参考掉落概率'"
          >
            掉率 {{ entry.dropRateText }}<em v-if="entry.isManualRate">自定</em>
          </span>
        </div>

        <div v-if="entry.dropNameCn && entry.dropNameCn !== props.itemSource?.itemNameCn" class="boss-card-sub">
          {{ entry.dropNameCn }}
        </div>
        <div v-else-if="entry.priceNote" class="boss-card-note">
          {{ entry.priceNote }}
        </div>

        <div class="boss-ticket-row">
          <span class="boss-ticket-row__label">门票</span>
          <span class="boss-ticket-row__items" :title="ticketSummaryTitle(entry)">
            {{ ticketSummaryText(entry) }}
          </span>
        </div>

        <div v-if="entry.profitReady && entry.profit" class="boss-metrics-grid">
          <div class="boss-metric">
            <span class="boss-metric__label">门票成本</span>
            <strong class="boss-metric__val">{{ formatChaosPrimary(entry.profit.ticketCostChaos, entry.profit.chaosPerDivine) }}</strong>
          </div>
          <div class="boss-metric">
            <span class="boss-metric__label">期望产出</span>
            <strong class="boss-metric__val">{{ formatChaosPrimary(entry.profit.expectedValueChaos, entry.profit.chaosPerDivine) }}</strong>
          </div>
          <div class="boss-metric">
            <span class="boss-metric__label">单次净利</span>
            <strong class="boss-metric__val" :class="profitToneClass(entry.profit.profitChaos)">
              {{ formatSignedChaosPrimary(entry.profit.profitChaos, entry.profit.chaosPerDivine) }}
            </strong>
          </div>
          <div class="boss-metric">
            <span class="boss-metric__label">ROI / 时薪</span>
            <strong class="boss-metric__val" :class="profitToneClass(entry.profit.roiPct)">
              {{ formatRoiAndDph(entry.profit) }}
            </strong>
          </div>
        </div>

        <div v-else class="boss-cache-empty">
          当前区服暂无价格库缓存，打开行情页可拉取实时门票与收益
        </div>

        <div v-if="entry.profitReady && entry.profit && (entry.profit.unpricedHighValueCount > 0 || entry.profit.unpricedTicketCount > 0)" class="boss-unpriced-hint">
          <template v-if="entry.profit.unpricedTicketCount > 0">
            含 {{ entry.profit.unpricedTicketCount }} 项未计价门票
            <template v-if="entry.profit.unpricedHighValueCount > 0"> · </template>
          </template>
          <template v-if="entry.profit.unpricedHighValueCount > 0">
            含 {{ entry.profit.unpricedHighValueCount }} 项未核价盲盒/高价掉落（按 0 计）
          </template>
        </div>

        <div class="boss-card-foot">
          <button
            type="button"
            class="boss-link-btn"
            :disabled="props.previewMode"
            :title="props.previewMode ? '预览模式不会跳转主窗口' : `跳转至行情 → Boss 利润并选中 ${entry.bossNameCn}（${entry.variantLabelCn}）`"
            @click="emit('open-boss-profit', entry.variantId)"
          >
            <span>在行情 → Boss 利润中查看</span>
            <span class="boss-link-btn__arrow" aria-hidden="true">→</span>
          </button>
        </div>
      </article>
    </div>
  </aside>
</template>

<script setup>
import { computed } from 'vue'
import { serverStorage } from '../../../shared/serverStorage.js'
import {
  BOSS_PROFIT_OVERRIDES_STORAGE_KEY,
  evaluateBossMatchesWithProfit
} from '../../../shared/itemSource.js'
import {
  formatPrimaryPrice,
  formatSignedPriceDiff
} from '../valuableBases/formatting.js'

const props = defineProps({
  itemSource: { type: Object, default: null },
  side: { type: String, default: 'right' },
  autoExpand: { type: Boolean, default: false },
  previewMode: { type: Boolean, default: false },
  overridesOverride: { type: Object, default: null }
})

const emit = defineEmits(['close', 'toggle-auto-expand', 'open-boss-profit'])

function readLocalOverrides() {
  if (props.overridesOverride && typeof props.overridesOverride === 'object') {
    return props.overridesOverride
  }
  try {
    return serverStorage.getItem(BOSS_PROFIT_OVERRIDES_STORAGE_KEY)
  } catch {
    return null
  }
}

const evaluatedMatches = computed(() => {
  const source = props.itemSource
  if (!source?.bossProfitMatches?.length) return []
  return evaluateBossMatchesWithProfit(source.bossProfitMatches, {
    bossProfitContext: source.bossProfitContext || null,
    overrides: readLocalOverrides()
  })
})

const matchCountLabel = computed(() => {
  const count = evaluatedMatches.value.length
  if (count <= 0) return ''
  return `${count} 个难度`
})

const contextStripText = computed(() => {
  const ctx = props.itemSource?.bossProfitContext
  if (!ctx) return ''
  const parts = []
  if (ctx.serverId === 'international') parts.push('国际服 poe.ninja')
  else parts.push('国服价格库')
  if (ctx.league) parts.push(ctx.league)
  const firstRate = evaluatedMatches.value[0]?.profit?.chaosPerDivine || Number(ctx.chaosPerDivine) || 0
  if (firstRate > 0) parts.push(`1D ≈ ${Math.round(firstRate)}C`)
  return parts.join(' · ')
})

function ticketSummaryText(entry) {
  const tickets = entry?.profit?.tickets || entry?.tickets || []
  if (!tickets.length) return '--'
  return tickets.map((t) => `${t.nameCn}${Number(t.amount) > 1 ? ` ×${t.amount}` : ''}`).join(' + ')
}

function ticketSummaryTitle(entry) {
  const tickets = entry?.profit?.tickets || entry?.tickets || []
  return tickets.map((t) => `${t.nameCn} (${t.nameEn}) ×${t.amount}`).join('\n')
}

function formatChaosPrimary(chaos, rate) {
  const num = Number(chaos)
  if (!Number.isFinite(num)) return '--'
  if (num === 0) return '0 C'
  return formatPrimaryPrice(num, rate, 'auto')
}

function formatSignedChaosPrimary(diffChaos, rate) {
  const num = Number(diffChaos)
  if (!Number.isFinite(num)) return '--'
  return formatSignedPriceDiff(num, rate, 'auto')
}

function formatRoiAndDph(profit) {
  const roiPart = (profit.roiPct !== null && profit.roiPct !== undefined && Number.isFinite(profit.roiPct))
    ? `${profit.roiPct > 0 ? '+' : ''}${profit.roiPct.toFixed(0)}%`
    : '--'
  let ratePart = ''
  if (profit.divinesPerHour !== null && profit.divinesPerHour !== undefined && Number.isFinite(profit.divinesPerHour)) {
    const val = profit.divinesPerHour
    ratePart = `${val > 0 ? '+' : ''}${val.toFixed(1)}D/h`
  } else if (profit.chaosPerHour !== null && profit.chaosPerHour !== undefined && Number.isFinite(profit.chaosPerHour)) {
    const val = profit.chaosPerHour
    ratePart = `${val > 0 ? '+' : ''}${Math.round(val)}C/h`
  }
  return ratePart ? `${roiPart} · ${ratePart}` : roiPart
}

function profitToneClass(value) {
  const num = Number(value)
  if (value === null || value === undefined || !Number.isFinite(num) || num === 0) return 'is-neutral'
  return num > 0 ? 'is-profit' : 'is-loss'
}
</script>

<style scoped>
* { box-sizing: border-box; }
.source-wing {
  display: flex;
  flex-direction: column;
  width: 286px;
  min-width: 286px;
  height: auto;
  max-height: 100%;
  color: #e2d5bc;
  background: linear-gradient(180deg, rgba(18, 15, 11, 0.96), rgba(12, 10, 8, 0.97));
  border: 1px solid #745732;
  border-radius: var(--overlay-radius-md);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.68), inset 0 0 0 1px rgba(180, 138, 76, 0.14);
  overflow: hidden;
  font: var(--overlay-font-size)/1.32 var(--font-ui);
}

.source-wing-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  background: linear-gradient(180deg, rgba(72, 53, 29, 0.72), rgba(32, 23, 13, 0.92));
  border-bottom: 1px solid #6b4f2b;
}

.source-wing-head__title {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

.source-wing-head__title strong {
  color: color-mix(in srgb, var(--brand-color) 86%, white);
  font-size: var(--overlay-font-size);
  white-space: nowrap;
}

.source-wing-head__count {
  color: var(--text-secondary);
  font-size: var(--overlay-font-size-2xs);
  white-space: nowrap;
}

.source-wing-head__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.source-wing-auto-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--text-secondary);
  font-size: var(--overlay-font-size-2xs);
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

.source-wing-auto-toggle input {
  width: 12px;
  height: 12px;
  margin: 0;
  accent-color: var(--brand-color);
  cursor: pointer;
}

.source-wing-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 3px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}

.source-wing-close:hover {
  color: var(--text-primary);
  background: var(--surface-hover);
  border-color: var(--border-base);
}

.source-wing-meta {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 8px;
  background: rgba(24, 19, 13, 0.92);
  border-bottom: 1px solid rgba(116, 87, 50, 0.42);
  color: #b7a382;
  font-size: var(--overlay-font-size-2xs);
}

.source-wing-meta__text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.source-wing-meta__tag {
  flex: none;
  padding: 0 4px;
  border: 1px solid rgba(230, 162, 60, 0.45);
  border-radius: 3px;
  color: #f3c26b;
  font-size: 10px;
}

.source-wing-body {
  flex: 0 1 auto;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 7px;
  overflow-y: auto;
  min-height: 0;
}

.boss-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px 8px;
  background: rgba(23, 19, 14, 0.94);
  border: 1px solid rgba(116, 87, 50, 0.55);
  border-radius: var(--overlay-radius-sm);
}

.boss-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.boss-card-head__name {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.boss-card-head__name strong {
  color: var(--text-primary);
  font-size: var(--overlay-font-size);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.boss-diff-pill {
  flex: none;
  padding: 1px 5px;
  border-radius: 3px;
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.25;
  border: 1px solid transparent;
}

.boss-diff-pill.is-normal {
  color: var(--text-regular);
  background: var(--surface-2);
  border-color: var(--border-base);
}

.boss-diff-pill.is-uber {
  color: #ffd082;
  background: rgba(168, 108, 28, 0.24);
  border-color: rgba(220, 152, 54, 0.5);
}

.boss-rate-pill {
  flex: none;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(188, 142, 72, 0.16);
  border: 1px solid rgba(206, 158, 86, 0.42);
  color: #f3d297;
  font-family: var(--font-numeric);
  font-size: var(--overlay-font-size-xs);
  font-weight: 700;
  white-space: nowrap;
}

.boss-rate-pill em {
  margin-left: 3px;
  font-style: normal;
  font-weight: 400;
  font-size: 10px;
  color: #d8b578;
}

.boss-card-sub {
  color: color-mix(in srgb, var(--brand-color) 76%, white);
  font-size: var(--overlay-font-size-2xs);
}

.boss-card-note {
  color: var(--text-secondary);
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.35;
}

.boss-ticket-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 3px;
  background: rgba(34, 27, 19, 0.88);
  border: 1px solid rgba(102, 77, 44, 0.3);
  font-size: var(--overlay-font-size-2xs);
}

.boss-ticket-row__label {
  flex: none;
  color: var(--text-secondary);
}

.boss-ticket-row__items {
  min-width: 0;
  color: var(--text-regular);
  line-height: 1.35;
  word-break: break-word;
}

.boss-metrics-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px;
}

.boss-metric {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 4px 6px;
  background: rgba(34, 27, 19, 0.88);
  border: 1px solid rgba(102, 77, 44, 0.28);
  border-radius: 3px;
  min-width: 0;
}

.boss-metric__label {
  color: var(--text-secondary);
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.2;
}

.boss-metric__val {
  color: var(--text-primary);
  font-family: var(--font-numeric);
  font-size: var(--overlay-font-size-xs);
  font-weight: 700;
  line-height: 1.25;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.boss-metric__val.is-profit { color: #67d68d; }
.boss-metric__val.is-loss { color: #f08484; }
.boss-metric__val.is-neutral { color: var(--text-secondary); }

.boss-cache-empty {
  padding: 5px 7px;
  border-radius: 4px;
  background: var(--surface-2);
  color: var(--text-secondary);
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.35;
}

.boss-unpriced-hint {
  color: #e6be7a;
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.3;
}

.boss-card-foot {
  display: flex;
  justify-content: flex-end;
  padding-top: 2px;
}

.boss-link-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: 100%;
  min-height: 24px;
  padding: 3px 8px;
  border: 1px solid #8c6738;
  border-radius: 2px;
  background: linear-gradient(180deg, #3c2a16, #24190d);
  color: #ffd78d;
  font-size: var(--overlay-font-size-xs);
  font-weight: 600;
  cursor: pointer;
}

.boss-link-btn:hover:not(:disabled) {
  background: linear-gradient(180deg, #4b351c, #2f2111);
  border-color: #b7894c;
  color: #ffeaaf;
}

.boss-link-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.boss-link-btn__arrow {
  font-family: var(--font-numeric);
}
</style>
