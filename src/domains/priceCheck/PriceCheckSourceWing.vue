<template>
  <aside
    class="source-wing"
    :class="[`is-side-${props.side}`, { 'is-standalone': props.standalone }]"
    :aria-label="hasBossMatches ? '物品来源与 Boss 利润' : '物品来源'"
  >
    <header class="source-wing-head">
      <div class="source-wing-head__title">
        <strong>{{ headerTitle }}</strong>
        <span v-if="headerBadgeLabel" class="source-wing-head__count">{{ headerBadgeLabel }}</span>
      </div>
      <div class="source-wing-head__actions">
        <label
          class="source-wing-auto-toggle"
          :title="props.autoExpand ? '已开启：命中可定向刷取来源（Boss/限定/命运卡/特殊底材/配方）时自动展开，普通世界掉落不自动展开' : '点击开启：命中可定向刷取来源时自动展开侧翼'"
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
      <!-- 1. Boss 利润联动卡片（阶段 1 完整能力） -->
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

        <div
          v-if="entry.profitReady && entry.profit && (entry.profit.unpricedHighValueCount > 0 || entry.profit.noListingHighValueCount > 0 || entry.profit.unpricedTicketCount > 0 || entry.profit.noListingTicketCount > 0)"
          class="boss-unpriced-hint"
        >
          <template v-if="entry.profit.unpricedTicketCount > 0">
            含 {{ entry.profit.unpricedTicketCount }} 项未计价门票
            <template v-if="entry.profit.noListingTicketCount > 0 || entry.profit.unpricedHighValueCount > 0 || entry.profit.noListingHighValueCount > 0"> · </template>
          </template>
          <template v-if="entry.profit.noListingTicketCount > 0">
            含 {{ entry.profit.noListingTicketCount }} 项无挂单门票
            <template v-if="entry.profit.unpricedHighValueCount > 0 || entry.profit.noListingHighValueCount > 0"> · </template>
          </template>
          <template v-if="entry.profit.unpricedHighValueCount > 0">
            含 {{ entry.profit.unpricedHighValueCount }} 项未核价盲盒/高价掉落（按 0 计）
            <template v-if="entry.profit.noListingHighValueCount > 0"> · </template>
          </template>
          <template v-if="entry.profit.noListingHighValueCount > 0">
            含 {{ entry.profit.noListingHighValueCount }} 项无挂单盲盒/高价掉落（按 0 计）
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

      <!-- 2. Wiki 静态来源主卡片（非 Boss 利润表物品） -->
      <article v-if="wikiSource && !hasBossMatches" class="wiki-card">
        <div class="wiki-card-head">
          <span class="wiki-kind-tag" :class="wikiKindToneClass">{{ wikiSource.kindLabelCn }}</span>
          <div class="wiki-card-badges">
            <span v-if="wikiSource.replica" class="wiki-meta-pill is-replica">仿品</span>
            <span v-if="wikiSource.dropLevel > 0" class="wiki-meta-pill">Lv{{ wikiSource.dropLevel }}+</span>
            <span v-if="wikiSource.legacy" class="wiki-meta-pill is-legacy">遗产</span>
          </div>
        </div>

        <div v-if="wikiSource.legacy" class="wiki-legacy-banner">
          遗产（当前版本不再常规掉落）
        </div>

        <div v-if="wikiSource.summaryCn" class="wiki-summary">
          {{ wikiSource.summaryCn }}
        </div>

        <div v-if="wikiSource.rewardTextCn" class="wiki-row">
          <span class="wiki-row__label">兑换奖励</span>
          <span
            class="wiki-row__val"
            :title="wikiSource.rewardText && wikiSource.rewardText !== wikiSource.rewardTextCn ? wikiSource.rewardText : ''"
          >{{ wikiSource.rewardTextCn }}</span>
        </div>

        <div v-if="wikiSource.mechanics?.length" class="wiki-section">
          <span class="wiki-section__label">所属玩法</span>
          <div class="wiki-chip-list">
            <span v-for="mech in wikiSource.mechanics" :key="mech" class="wiki-chip is-mech">{{ mech }}</span>
          </div>
        </div>

        <div v-if="wikiSource.dropBosses?.length" class="wiki-section">
          <span class="wiki-section__label">掉落首领</span>
          <div class="wiki-chip-list">
            <span
              v-for="boss in visibleBosses"
              :key="boss.en || boss.cn"
              class="wiki-chip is-boss"
              :title="boss.en && boss.en !== boss.cn ? boss.en : boss.cn"
            >{{ boss.cn }}</span>
            <span v-if="overflowBossCount > 0" class="wiki-chip is-more" :title="overflowBossTooltip">
              +{{ overflowBossCount }} 处
            </span>
          </div>
        </div>

        <div v-if="wikiSource.dropAreas?.length" class="wiki-section">
          <span class="wiki-section__label">掉落地图 / 区域</span>
          <div class="wiki-chip-list">
            <span
              v-for="area in visibleAreas"
              :key="area.en || area.cn"
              class="wiki-chip is-area"
              :title="area.en && area.en !== area.cn ? area.en : area.cn"
            >{{ area.cn }}</span>
            <span v-if="overflowAreaCount > 0" class="wiki-chip is-more" :title="overflowAreaTooltip">
              +{{ overflowAreaCount }} 处
            </span>
          </div>
        </div>

        <div v-if="wikiSource.recipes?.length" class="wiki-section">
          <span class="wiki-section__label">商贩配方</span>
          <div class="wiki-recipe-list">
            <div v-for="(recipe, idx) in wikiSource.recipes.slice(0, 3)" :key="idx" class="wiki-recipe-item">
              <div class="wiki-recipe-parts">
                {{ formatRecipeIngredients(recipe) }}
              </div>
              <div v-if="recipe.noteCn" class="wiki-recipe-note">{{ recipe.noteCn }}</div>
            </div>
          </div>
        </div>

        <div v-if="displayDropNote" class="wiki-drop-note">
          {{ displayDropNote }}
        </div>
      </article>

      <!-- 3. 关联命运卡区块（世界暗金如魔血/猎首，或 Boss 暗金同时有专属命运卡时复用） -->
      <article v-if="wikiSource?.divinationCards?.length" class="wiki-card is-sub-card">
        <div class="wiki-sub-head">
          <strong>关联命运卡</strong>
          <span class="wiki-sub-count">{{ wikiSource.divinationCards.length }} 张</span>
        </div>
        <div class="wiki-divcard-list">
          <div
            v-for="card in visibleDivCards"
            :key="card.en || card.cn"
            class="wiki-divcard-row"
            :title="card.en && card.en !== card.cn ? `${card.cn} (${card.en})` : card.cn"
          >
            <div class="wiki-divcard-main">
              <strong class="wiki-divcard-name">《{{ card.cn }}》</strong>
              <span class="wiki-divcard-stack">×{{ card.stack }}</span>
            </div>
            <div v-if="card.drop" class="wiki-divcard-drop">{{ card.drop }}</div>
          </div>
        </div>
      </article>

      <!-- 4. 命中 Boss 利润表时的轻量补充来源（如额外商贩配方或特殊掉落说明） -->
      <article v-if="hasBossMatches && supplementalWikiRecipes.length" class="wiki-card is-sub-card">
        <div class="wiki-sub-head">
          <strong>其他获取途径</strong>
        </div>
        <div class="wiki-recipe-list">
          <div v-for="(recipe, idx) in supplementalWikiRecipes" :key="idx" class="wiki-recipe-item">
            <div class="wiki-recipe-parts">{{ formatRecipeIngredients(recipe) }}</div>
            <div v-if="recipe.noteCn" class="wiki-recipe-note">{{ recipe.noteCn }}</div>
          </div>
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
  ITEM_SOURCE_KINDS,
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
  standalone: { type: Boolean, default: false },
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

const hasBossMatches = computed(() => evaluatedMatches.value.length > 0)
const wikiSource = computed(() => props.itemSource?.wikiSource || null)

const headerTitle = computed(() => (hasBossMatches.value ? '来源与 Boss 利润' : '物品来源'))

const headerBadgeLabel = computed(() => {
  if (hasBossMatches.value) return `${evaluatedMatches.value.length} 个难度`
  if (wikiSource.value?.dropLevel > 0 && wikiSource.value.primaryKind === ITEM_SOURCE_KINDS.WORLD_DROP) {
    return `Lv${wikiSource.value.dropLevel}+`
  }
  return wikiSource.value?.kindLabelCn || ''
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

const wikiKindToneClass = computed(() => {
  const src = wikiSource.value
  if (!src) return 'is-default'
  if (src.legacy) return 'is-legacy'
  if (src.primaryKind === ITEM_SOURCE_KINDS.WORLD_DROP) {
    return src.divinationCards?.length ? 'is-card' : 'is-world'
  }
  if (src.primaryKind === ITEM_SOURCE_KINDS.DIVINATION_CARD) return 'is-card'
  if (src.primaryKind === ITEM_SOURCE_KINDS.SPECIAL_BASE) return 'is-base'
  if (src.primaryKind === ITEM_SOURCE_KINDS.VENDOR_RECIPE) return 'is-recipe'
  return 'is-restricted'
})

const MAX_VISIBLE_CHIPS = 8

const visibleBosses = computed(() => (wikiSource.value?.dropBosses || []).slice(0, MAX_VISIBLE_CHIPS))
const overflowBossCount = computed(() => Math.max(0, (wikiSource.value?.dropBosses?.length || 0) - MAX_VISIBLE_CHIPS))
const overflowBossTooltip = computed(() => (wikiSource.value?.dropBosses || []).slice(MAX_VISIBLE_CHIPS).map((b) => b.cn).join('、'))

const visibleAreas = computed(() => (wikiSource.value?.dropAreas || []).slice(0, MAX_VISIBLE_CHIPS))
const overflowAreaCount = computed(() => Math.max(0, (wikiSource.value?.dropAreas?.length || 0) - MAX_VISIBLE_CHIPS))
const overflowAreaTooltip = computed(() => (wikiSource.value?.dropAreas || []).slice(MAX_VISIBLE_CHIPS).map((a) => a.cn).join('、'))

const visibleDivCards = computed(() => (wikiSource.value?.divinationCards || []).slice(0, 6))
const supplementalWikiRecipes = computed(() => (wikiSource.value?.recipes || []).slice(0, 2))

const displayDropNote = computed(() => {
  const src = wikiSource.value
  const text = String(src?.noteCn || '').trim()
  if (!text) return ''
  if (text.length > 260) return `${text.slice(0, 257)}…`
  return text
})

function formatRecipeIngredients(recipe) {
  return (recipe?.ingredients || [])
    .map((item) => `${item.cn || item.en}${Number(item.amount) > 1 ? ` ×${item.amount}` : ''}`)
    .join(' + ')
}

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

.source-wing.is-standalone {
  width: 100%;
  min-width: 0;
  max-height: 100vh;
  box-shadow: inset 0 0 0 1px rgba(180, 138, 76, 0.14);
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

.boss-card,
.wiki-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px 8px;
  background: rgba(23, 19, 14, 0.94);
  border: 1px solid rgba(116, 87, 50, 0.55);
  border-radius: var(--overlay-radius-sm);
}

.wiki-card.is-sub-card {
  border-color: rgba(116, 87, 50, 0.4);
  background: rgba(20, 17, 13, 0.92);
}

.boss-card-head,
.wiki-card-head,
.wiki-sub-head {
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

/* Wiki 来源区块样式（与 PoE 暖黑金风格一致） */
.wiki-kind-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: var(--overlay-font-size-2xs);
  font-weight: 600;
  border: 1px solid transparent;
}

.wiki-kind-tag.is-restricted {
  color: #ffd286;
  background: rgba(168, 108, 28, 0.24);
  border-color: rgba(214, 152, 60, 0.5);
}

.wiki-kind-tag.is-card {
  color: #b8e2ff;
  background: rgba(56, 118, 168, 0.22);
  border-color: rgba(102, 168, 218, 0.45);
}

.wiki-kind-tag.is-base {
  color: #e6d5b2;
  background: rgba(128, 102, 66, 0.22);
  border-color: rgba(176, 142, 92, 0.45);
}

.wiki-kind-tag.is-recipe {
  color: #c2e6b0;
  background: rgba(74, 132, 68, 0.22);
  border-color: rgba(116, 180, 104, 0.45);
}

.wiki-kind-tag.is-world {
  color: #c5b69d;
  background: rgba(88, 76, 60, 0.24);
  border-color: rgba(132, 114, 88, 0.42);
}

.wiki-kind-tag.is-legacy {
  color: #f3a69e;
  background: rgba(154, 62, 54, 0.24);
  border-color: rgba(206, 98, 88, 0.48);
}

.wiki-card-badges {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.wiki-meta-pill {
  padding: 1px 5px;
  border-radius: 3px;
  background: rgba(42, 34, 24, 0.9);
  border: 1px solid rgba(116, 92, 58, 0.42);
  color: #d4c3a4;
  font-family: var(--font-numeric);
  font-size: var(--overlay-font-size-2xs);
}

.wiki-meta-pill.is-replica {
  color: #b9e2ff;
  border-color: rgba(102, 168, 218, 0.45);
}

.wiki-meta-pill.is-legacy {
  color: #f3a69e;
  border-color: rgba(206, 98, 88, 0.48);
}

.wiki-legacy-banner {
  padding: 4px 6px;
  border-radius: 3px;
  background: rgba(132, 46, 38, 0.24);
  border: 1px solid rgba(206, 98, 88, 0.42);
  color: #f6b3ab;
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.3;
}

.wiki-summary {
  color: #efe3cc;
  font-size: var(--overlay-font-size-xs);
  line-height: 1.4;
}

.wiki-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 3px;
  background: rgba(34, 27, 19, 0.88);
  border: 1px solid rgba(102, 77, 44, 0.3);
  font-size: var(--overlay-font-size-2xs);
}

.wiki-row__label {
  flex: none;
  color: var(--text-secondary);
}

.wiki-row__val {
  min-width: 0;
  color: #f6d89c;
  word-break: break-word;
  line-height: 1.35;
}

.wiki-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.wiki-section__label {
  color: var(--text-secondary);
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.2;
}

.wiki-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.wiki-chip {
  padding: 1px 6px;
  border-radius: 3px;
  background: rgba(38, 30, 21, 0.92);
  border: 1px solid rgba(116, 87, 50, 0.38);
  color: #e4d6bd;
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.35;
}

.wiki-chip.is-boss {
  color: #ffd78d;
  border-color: rgba(188, 134, 58, 0.48);
  background: rgba(66, 46, 22, 0.45);
}

.wiki-chip.is-area {
  color: #d6e4c4;
  border-color: rgba(112, 146, 88, 0.44);
  background: rgba(40, 52, 32, 0.42);
}

.wiki-chip.is-mech {
  color: #e9cfa0;
}

.wiki-chip.is-more {
  color: var(--text-secondary);
  border-style: dashed;
}

.wiki-recipe-list,
.wiki-divcard-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.wiki-recipe-item,
.wiki-divcard-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px 6px;
  border-radius: 3px;
  background: rgba(34, 27, 19, 0.88);
  border: 1px solid rgba(102, 77, 44, 0.3);
}

.wiki-recipe-parts {
  color: #efe2c8;
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.35;
  word-break: break-word;
}

.wiki-recipe-note,
.wiki-drop-note {
  color: var(--text-secondary);
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.38;
  word-break: break-word;
}

.wiki-drop-note {
  padding-top: 3px;
  border-top: 1px dashed rgba(116, 87, 50, 0.32);
}

.wiki-sub-head strong {
  color: #e6cfa2;
  font-size: var(--overlay-font-size-xs);
}

.wiki-sub-count {
  color: var(--text-secondary);
  font-size: var(--overlay-font-size-2xs);
  font-family: var(--font-numeric);
}

.wiki-divcard-main {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.wiki-divcard-name {
  color: #b8e2ff;
  font-size: var(--overlay-font-size-xs);
  font-weight: 600;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wiki-divcard-stack {
  flex: none;
  color: #f3d297;
  font-family: var(--font-numeric);
  font-size: var(--overlay-font-size-2xs);
}

.wiki-divcard-drop {
  color: #c8bda6;
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.3;
}
</style>
