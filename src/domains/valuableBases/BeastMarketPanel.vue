<template>
  <div class="beast-market-panel">
    <!-- 顶部状态与批量核价工具栏 -->
    <el-card shadow="never" class="bm-toolbar-card">
      <div class="bm-status-row">
        <div class="bm-status-row__left">
          <span class="bm-label">
            {{ isInternational ? '国际服价格库' : '国服价格库' }}
            <template v-if="effectiveLeague"> · {{ effectiveLeague }}</template>
          </span>
          <span v-if="snapshotMeta.updatedAt" class="bm-muted">
            更新：{{ formatTime(snapshotMeta.updatedAt) }}
            <template v-if="cacheBadge">（{{ cacheBadge }}）</template>
          </span>
          <el-tag size="small" effect="plain" type="info" class="mono-num">
            已定价 {{ pricedCount }} / {{ items.length }}
          </el-tag>
          <el-tag v-if="unpricedCount > 0" size="small" effect="plain" type="warning" class="mono-num">
            待核价 {{ unpricedCount }}
          </el-tag>
          <el-tag v-if="noListingCount > 0" size="small" effect="plain" type="info" class="mono-num">
            无挂单 {{ noListingCount }}
          </el-tag>
          <el-button
            v-if="!canMarketCheck"
            link
            type="primary"
            size="small"
            @click="emit('go-account-settings')"
          >
            前往账号与赛季设置 →
          </el-button>
        </div>

        <div class="bm-status-row__right">
          <template v-if="batchProgress.running">
            <el-button size="small" type="danger" plain @click="cancelBatchCheck">
              取消核价
            </el-button>
          </template>
          <template v-else>
            <el-button
              v-if="selectedIds.length > 0"
              size="small"
              plain
              :disabled="loadingSnapshot"
              @click="startBatchCheckSelected"
            >
              核价已选 ({{ selectedIds.length }})
            </el-button>
            <el-button
              size="small"
              type="primary"
              :disabled="loadingSnapshot"
              @click="startBatchCheckHot"
            >
              {{ hotMissingCount > 0 ? `补齐热门缺价 (${hotMissingCount})` : '刷新热门 Top 16' }}
            </el-button>
          </template>
          <el-button
            size="small"
            type="primary"
            plain
            :loading="loadingSnapshot"
            :disabled="loadingSnapshot || refreshCooldown > 0 || batchProgress.running"
            @click="loadSnapshot({ forceRefresh: true })"
          >
            {{ refreshButtonLabel }}
          </el-button>
        </div>
      </div>

      <!-- 批量核价进度条 -->
      <div v-if="batchProgress.running" class="bm-batch-progress">
        <div class="bm-batch-progress__row">
          <span>
            正在串行核价：{{ batchProgress.currentTitle || '准备中…' }}
            （{{ batchProgress.current }} / {{ batchProgress.total }}）
          </span>
          <span v-if="batchProgress.waitSeconds > 0" class="bm-rate-wait-pill">
            遵循官方限流，等待约 {{ batchProgress.waitSeconds }} 秒…
          </span>
        </div>
        <el-progress
          :percentage="batchProgress.total ? Math.round((batchProgress.current / batchProgress.total) * 100) : 0"
          :stroke-width="6"
          :show-text="false"
        />
      </div>

      <el-alert
        v-if="snapshotError"
        type="error"
        :title="snapshotError"
        show-icon
        closable
        class="bm-compact-alert"
        @close="snapshotError = ''"
      />
      <el-alert
        v-else-if="snapshotMeta.warnings.length"
        type="warning"
        :title="snapshotMeta.warnings.join('；')"
        :closable="false"
        show-icon
        class="bm-compact-alert"
      />
    </el-card>

    <!-- 正则筛选联动区 -->
    <el-card shadow="never" class="bm-regex-card">
      <div class="bm-regex-controls">
        <div class="bm-regex-controls__left">
          <el-radio-group v-model="regexMode" size="small">
            <el-radio-button value="keep">留高价（包含）</el-radio-button>
            <el-radio-button value="clear">清低价（! 排除）</el-radio-button>
          </el-radio-group>

          <div class="bm-threshold-group">
            <span class="bm-label">最低价</span>
            <el-radio-group v-model="thresholdPreset" size="small" @change="onThresholdPresetChange">
              <el-radio-button
                v-for="preset in BEAST_THRESHOLD_PRESETS"
                :key="preset.id"
                :value="preset.id"
              >
                {{ preset.label }}
              </el-radio-button>
              <el-radio-button value="custom">自定义</el-radio-button>
            </el-radio-group>

            <template v-if="thresholdPreset === 'custom'">
              <el-input-number
                v-model="customThresholdValue"
                size="small"
                :min="0"
                :step="customThresholdUnit === 'divine' ? 0.5 : 10"
                :precision="customThresholdUnit === 'divine' ? 1 : 0"
                controls-position="right"
                class="bm-custom-threshold-input"
                @change="applyThresholdSelection"
              />
              <el-select
                v-model="customThresholdUnit"
                size="small"
                class="bm-unit-select"
                @change="applyThresholdSelection"
              >
                <el-option value="chaos" label="C" />
                <el-option value="divine" label="D" />
              </el-select>
            </template>
          </div>

          <div class="bm-quick-select">
            <el-button link type="primary" size="small" :disabled="pricedCount === 0" @click="selectAllPriced">
              全选已定价
            </el-button>
            <el-button link type="info" size="small" :disabled="selectedIds.length === 0" @click="clearSelection">
              清空
            </el-button>
          </div>
        </div>

        <div class="bm-regex-controls__right">
          <span class="bm-muted mono-num">已选 {{ selectedIds.length }} 只</span>
          <el-tag
            size="small"
            effect="plain"
            :type="regexCountTagType"
            class="mono-num"
            :title="regexResult.overHardLimit ? '超出 250 字符硬上限' : (regexResult.overSoftLimit ? '超出猎魔笔记约 100 字符搜索上限' : '猎魔笔记搜索框建议 100 字符以内')"
          >
            {{ regexResult.length }} / {{ BESTIARY_REGEX_SOFT_LIMIT }}
          </el-tag>
          <el-button
            size="small"
            type="primary"
            :disabled="!regexResult.canCopy"
            @click="copyRegex"
          >
            复制正则
          </el-button>
          <el-button
            size="small"
            plain
            :disabled="selectedIds.length === 0"
            @click="syncToBeastRegex"
          >
            同步到野兽正则
          </el-button>
        </div>
      </div>

      <div class="bm-regex-preview-row">
        <el-input
          :model-value="regexResult.regex"
          size="small"
          readonly
          class="bm-regex-input mono-num"
          placeholder="按最低价阈值筛选或勾选下方野兽，自动生成猎魔笔记可用正则"
        />
        <span class="bm-regex-mode-hint">
          {{ regexMode === 'clear' ? '排除已选高价兽，粘贴至猎魔笔记搜索框后可安全清仓低价兽' : '匹配已选高价野兽，与「正则 → 野兽」同口径' }}
        </span>
      </div>

      <div v-if="regexResult.softLimitWarning" class="bm-soft-warning">
        {{ regexResult.softLimitWarning }}
      </div>
      <div v-if="regexWarnings.length" class="bm-regex-warnings">
        <el-alert
          v-for="warning in regexWarnings"
          :key="warning"
          type="warning"
          :title="warning"
          :closable="false"
          show-icon
          class="bm-compact-alert"
        />
      </div>
    </el-card>

    <!-- 筛选与野兽价格表 -->
    <el-card shadow="never" class="bm-table-card">
      <div class="bm-filter-bar">
        <el-input
          v-model="searchQuery"
          size="small"
          clearable
          placeholder="搜索中文/英文野兽名称…"
          class="bm-search-input"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>

        <el-select v-model="familyFilter" size="small" class="bm-family-select">
          <el-option value="all" label="全部科目" />
          <el-option
            v-for="fam in BEAST_FAMILIES"
            :key="fam.id"
            :value="fam.id"
            :label="fam.label"
          />
        </el-select>

        <el-radio-group v-model="statusFilter" size="small">
          <el-radio-button value="all">全部 ({{ items.length }})</el-radio-button>
          <el-radio-button value="priced">已定价 ({{ pricedCount }})</el-radio-button>
          <el-radio-button value="unpriced">待核价 ({{ unpricedCount }})</el-radio-button>
          <el-radio-button value="no_listings">无挂单 ({{ noListingCount }})</el-radio-button>
          <el-radio-button value="hot">热门 Top 16</el-radio-button>
        </el-radio-group>
      </div>

      <el-table
        v-loading="loadingSnapshot"
        :data="sortedRows"
        row-key="id"
        stripe
        size="small"
        class="bm-table"
        empty-text="当前筛选条件下无匹配野兽"
        @sort-change="onSortChange"
      >
        <el-table-column width="38" align="center">
          <template #header>
            <el-checkbox
              :model-value="allVisibleSelected"
              :indeterminate="someVisibleSelected"
              aria-label="全选当前列表野兽"
              @change="toggleSelectVisible"
            />
          </template>
          <template #default="{ row }">
            <el-checkbox
              :model-value="selectedSet.has(row.id)"
              :aria-label="`勾选 ${row.cnName}`"
              @change="(checked) => toggleRowSelection(row.id, checked)"
            />
          </template>
        </el-table-column>

        <el-table-column label="野兽名称" min-width="200">
          <template #default="{ row }">
            <div class="bm-name-cell">
              <div class="bm-icon-box" :class="{ 'is-fallback': !activeIcon(row) }">
                <img
                  v-if="activeIcon(row)"
                  :src="activeIcon(row)"
                  :alt="primaryBeastName(row)"
                  class="bm-icon-img"
                  loading="lazy"
                  decoding="async"
                  @error="onIconError(row.icon)"
                >
                <span v-else class="bm-icon-badge" aria-hidden="true">
                  {{ row.familyLabel.slice(0, 1) }}
                </span>
              </div>
              <div class="bm-name-cell__text">
                <div class="bm-name-cell__head">
                  <strong class="bm-name-cell__main">{{ primaryBeastName(row) }}</strong>
                  <el-tag v-if="row.isHot" size="small" effect="plain" type="warning" class="bm-hot-tag">
                    热门
                  </el-tag>
                </div>
                <span v-if="secondaryBeastName(row)" class="bm-name-cell__sub">
                  {{ secondaryBeastName(row) }}
                </span>
              </div>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="科目" width="76" align="center">
          <template #default="{ row }">
            <el-tag size="small" effect="plain" type="info">{{ row.familyLabel }}</el-tag>
          </template>
        </el-table-column>

        <el-table-column
          prop="chaosValue"
          label="本服价格"
          width="130"
          align="right"
          sortable="custom"
          :sort-orders="['descending', 'ascending', null]"
        >
          <template #default="{ row }">
            <div v-if="row.isPriced" class="bm-price-cell mono-num">
              <strong class="bm-price-cell__primary">
                {{ formatPrimaryPrice(row.chaosValue, effectiveChaosPerDivine, priceUnit) }}
              </strong>
              <span
                v-if="formatSecondaryPrice(row.chaosValue, effectiveChaosPerDivine, priceUnit)"
                class="bm-price-cell__sub"
              >
                {{ formatSecondaryPrice(row.chaosValue, effectiveChaosPerDivine, priceUnit) }}
              </span>
            </div>
            <div v-else-if="row.isNoListings" class="bm-unpriced-cell">
              <span class="bm-muted mono-num">--</span>
              <el-tooltip :content="noListingsTooltip(row)" placement="top">
                <el-tag size="small" effect="plain" type="info">无挂单</el-tag>
              </el-tooltip>
            </div>
            <div v-else class="bm-unpriced-cell">
              <span class="bm-muted mono-num">--</span>
              <el-tag size="small" effect="plain" type="warning">待核价</el-tag>
            </div>
          </template>
        </el-table-column>

        <el-table-column
          prop="change7d"
          label="7日涨跌 / 样本"
          width="136"
          align="right"
          sortable="custom"
          :sort-orders="['descending', 'ascending', null]"
        >
          <template #default="{ row }">
            <div class="bm-trend-cell mono-num">
              <span :class="changeClass(row.change7d)">{{ formatChange7d(row.change7d) }}</span>
              <span class="bm-trend-cell__count">{{ formatSampleText(row) }}</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="来源 / 市集" width="128">
          <template #default="{ row }">
            <div class="bm-source-cell">
              <el-tooltip
                :disabled="row.priceSource !== 'no_listings'"
                :content="noListingsTooltip(row)"
                placement="top"
              >
                <el-tag
                  size="small"
                  effect="plain"
                  :type="sourceTagType(row.priceSource)"
                >
                  {{ sourceLabel(row.priceSource) }}
                </el-tag>
              </el-tooltip>
              <el-button
                link
                type="primary"
                size="small"
                :loading="openingTradeIds.has(row.id)"
                @click="openBeastTrade(row)"
              >
                市集
              </el-button>
            </div>
            <div v-if="rowErrors[row.id]" class="bm-row-error" :title="rowErrors[row.id].message">
              {{ rowErrors[row.id].badge }}：{{ rowErrors[row.id].message }}
            </div>
          </template>
        </el-table-column>

        <el-table-column label="操作" width="88" align="right" class-name="bm-action-col">
          <template #default="{ row }">
            <el-button
              size="small"
              plain
              class="bm-compact-btn"
              :loading="checkingIds.has(row.id)"
              :disabled="batchProgress.running"
              @click="checkSingleBeast(row)"
            >
              核价
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Search } from '@element-plus/icons-vue'
import { electronApi } from '@/api/electron.js'
import { BEAST_FAMILIES, BEAST_MARKET_CATALOG, HOT_BEAST_IDS } from '../../../shared/beastMarketCatalog.js'
import { currentServer } from '@/utils/serverContext.js'
import { recordFeatureUsage } from '@/utils/featureUsage.js'
import { catalogDisplayText, useLocalizedCatalog } from '@/utils/localizedCatalog.js'
import { useFeatureModulesStore } from '@/stores/featureModules.js'
import { useRegexPresetStore } from '../regex/regexPresetStore.js'
import { localizedResultState } from '../regex/localizedRegex.js'
import {
  BEAST_THRESHOLD_PRESETS,
  BESTIARY_REGEX_SOFT_LIMIT,
  buildBeastMarketRegex,
  resolveBeastThresholdChaos,
  selectBeastIdsByThreshold,
  syncBeastSelectionToRegexStore
} from './beastMarketRegex.js'
import {
  buildMarketRefreshFeedback,
  classifyMarketQuoteError,
  ensureMinLoadingDuration,
  formatChange7d,
  formatMarketCacheBadge,
  formatMarketRefreshButtonLabel,
  formatPrimaryPrice,
  formatSecondaryPrice,
  formatValuableBasesError
} from './formatting.js'

const props = defineProps({
  serverId: { type: String, default: 'cn' },
  serverLabel: { type: String, default: '国服' },
  authLeague: { type: String, default: '' },
  canMarketCheck: { type: Boolean, default: false },
  priceUnit: { type: String, default: 'auto' }
})

const emit = defineEmits(['rate-change', 'go-account-settings'])

const router = useRouter()
const regexPresetStore = useRegexPresetStore()
const featureModulesStore = useFeatureModulesStore()

const isInternational = computed(() => props.serverId === 'international')
const regexLanguage = computed(() => (isInternational.value ? 'en' : 'zh-CN'))
const localization = useLocalizedCatalog(BEAST_MARKET_CATALOG.map((item) => item.enName), {
  serverId: props.serverId || currentServer.id
})

const loadingSnapshot = ref(false)
const snapshotError = ref('')
const items = ref(
  BEAST_MARKET_CATALOG.map((beast) => ({
    ...beast,
    isPriced: false,
    isNoListings: false,
    chaosValue: null,
    divineValue: null,
    change7d: null,
    listingCount: null,
    totalListings: null,
    sellerCount: null,
    reporterCount: null,
    confidence: 'unpriced',
    lowConfidence: false,
    icon: '',
    baseType: '',
    tradeUrl: '',
    priceSource: 'unpriced',
    provider: '',
    checkedAt: '',
    expiresAt: '',
    emptyCount: 0,
    updatedAt: ''
  }))
)
const snapshotMeta = reactive({
  league: '',
  provider: '',
  chaosPerDivine: 0,
  updatedAt: '',
  fromCache: false,
  stale: false,
  warnings: []
})

const refreshCooldown = ref(0)
let cooldownTimer = null
let unsubscribeBatchProgress = null
let isUnmounted = false

const checkingIds = ref(new Set())
const openingTradeIds = ref(new Set())
const rowErrors = reactive({})
const failedIconUrls = reactive({})

const batchProgress = reactive({
  running: false,
  current: 0,
  total: 0,
  currentTitle: '',
  waitSeconds: 0
})

// 筛选与排序
const searchQuery = ref('')
const familyFilter = ref('all')
const statusFilter = ref('all')
const sortState = reactive({
  prop: 'chaosValue',
  order: 'descending'
})

// 正则联动状态
const regexMode = ref('keep')
const thresholdPreset = ref('10')
const customThresholdValue = ref(20)
const customThresholdUnit = ref('chaos')
const selectedIds = ref([])
const hasManualSelection = ref(false)

const effectiveLeague = computed(() => String(snapshotMeta.league || props.authLeague || '').trim())
const effectiveChaosPerDivine = computed(() => Number(snapshotMeta.chaosPerDivine) || 0)
const pricedCount = computed(() => items.value.filter((item) => item.isPriced).length)
const noListingCount = computed(() => items.value.filter((item) => item.isNoListings).length)
const unpricedCount = computed(() => items.value.filter((item) => !item.isPriced && !item.isNoListings).length)
const hotMissingIds = computed(() => {
  const byId = new Map(items.value.map((item) => [item.id, item]))
  return HOT_BEAST_IDS.filter((id) => {
    const row = byId.get(id)
    return row && !row.isPriced && !row.isNoListings
  })
})
const hotMissingCount = computed(() => hotMissingIds.value.length)

const cacheBadge = computed(() => formatMarketCacheBadge({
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

const selectedSet = computed(() => new Set(selectedIds.value))

const filteredRows = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return items.value.filter((row) => {
    if (familyFilter.value !== 'all' && row.family !== familyFilter.value) return false
    if (statusFilter.value === 'priced' && !row.isPriced) return false
    if (statusFilter.value === 'unpriced' && (row.isPriced || row.isNoListings)) return false
    if (statusFilter.value === 'no_listings' && !row.isNoListings) return false
    if (statusFilter.value === 'hot' && !row.isHot) return false
    if (!q) return true
    const hay = `${row.cnName} ${row.enName} ${row.familyLabel}`.toLowerCase()
    return q.split(/\s+/).filter(Boolean).every((tok) => hay.includes(tok))
  })
})

const sortedRows = computed(() => {
  const list = [...filteredRows.value]
  const prop = sortState.prop
  const order = sortState.order
  if (!prop || (order !== 'ascending' && order !== 'descending')) {
    // 默认序：已定价按价格降序，未核价按目录原序（绝不引入国际服价格排序）
    return list.sort((a, b) => {
      if (a.isPriced && !b.isPriced) return -1
      if (!a.isPriced && b.isPriced) return 1
      if (a.isPriced && b.isPriced && a.chaosValue !== b.chaosValue) {
        return b.chaosValue - a.chaosValue
      }
      return a.catalogIndex - b.catalogIndex
    })
  }
  return list.sort((a, b) => {
    const aVal = prop === 'chaosValue'
      ? (a.isPriced ? Number(a.chaosValue) : null)
      : (a.change7d !== null && a.change7d !== undefined ? Number(a.change7d) : null)
    const bVal = prop === 'chaosValue'
      ? (b.isPriced ? Number(b.chaosValue) : null)
      : (b.change7d !== null && b.change7d !== undefined ? Number(b.change7d) : null)
    const aNull = aVal === null || !Number.isFinite(aVal)
    const bNull = bVal === null || !Number.isFinite(bVal)
    if (aNull && bNull) return a.catalogIndex - b.catalogIndex
    if (aNull) return 1
    if (bNull) return -1
    const diff = order === 'ascending' ? aVal - bVal : bVal - aVal
    return diff !== 0 ? diff : a.catalogIndex - b.catalogIndex
  })
})

const allVisibleSelected = computed(() => (
  sortedRows.value.length > 0 && sortedRows.value.every((row) => selectedSet.value.has(row.id))
))
const someVisibleSelected = computed(() => (
  !allVisibleSelected.value && sortedRows.value.some((row) => selectedSet.value.has(row.id))
))

const activeAliases = computed(() => (
  isInternational.value && localization.revision.value ? localization.aliases.value : null
))

const regexResult = computed(() => {
  const raw = buildBeastMarketRegex({
    selectedIds: selectedIds.value,
    mode: regexMode.value,
    language: regexLanguage.value,
    aliases: activeAliases.value
  })
  if (!isInternational.value) return raw
  const localized = localizedResultState(raw, localization)
  return {
    ...raw,
    ...localized,
    canCopy: Boolean(localized.regex)
  }
})

const regexWarnings = computed(() => {
  const list = Array.isArray(regexResult.value.warnings) ? regexResult.value.warnings : []
  return list.filter(Boolean)
})

const regexCountTagType = computed(() => {
  if (regexResult.value.overHardLimit) return 'danger'
  if (regexResult.value.overSoftLimit) return 'warning'
  return 'info'
})

watch(() => props.priceUnit, (unit) => {
  if (unit === 'divine') customThresholdUnit.value = 'divine'
  else if (unit === 'chaos') customThresholdUnit.value = 'chaos'
})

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

function formatTime(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return String(iso)
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function primaryBeastName(row) {
  if (isInternational.value) {
    return catalogDisplayText(row.enName, localization.aliases.value) || row.enName
  }
  return row.cnName
}

function secondaryBeastName(row) {
  if (isInternational.value) {
    const primary = primaryBeastName(row)
    return primary !== row.enName ? row.enName : row.cnName
  }
  return row.enName
}

function activeIcon(row) {
  const url = String(row?.icon || '').trim()
  if (!url || failedIconUrls[url]) return ''
  return url
}

function onIconError(url) {
  if (url) failedIconUrls[url] = true
}

function changeClass(val) {
  const num = Number(val)
  if (val === null || val === undefined || !Number.isFinite(num) || num === 0) return 'bm-muted'
  return num > 0 ? 'bm-trend-up' : 'bm-trend-down'
}

function formatSampleText(row) {
  if (!row.isPriced) return '--'
  if (row.priceSource === 'trade') {
    if (row.totalListings > 0) return `共 ${row.totalListings} 挂单`
    if (row.listingCount > 0) return `${row.listingCount} 卖家`
  }
  if (row.sellerCount > 0) return `${row.sellerCount} 卖家`
  if (row.listingCount > 0) return `${row.listingCount} 挂单`
  if (row.reporterCount > 0) return `${row.reporterCount} 上报`
  return '--'
}

function sourceLabel(source) {
  if (source === 'trade') return '实价'
  if (source === 'crowdsourced') return '众包'
  if (source === 'poe.ninja') return 'poe.ninja'
  if (source === 'no_listings') return '无挂单'
  return '待核价'
}

function sourceTagType(source) {
  if (source === 'trade') return 'success'
  if (source === 'no_listings') return 'info'
  if (source === 'crowdsourced' || source === 'poe.ninja') return 'info'
  return 'warning'
}

function noListingsTooltip(row) {
  const checkedText = row?.checkedAt ? `于 ${formatTime(row.checkedAt)} ` : '近期'
  return `价格库${checkedText}核查暂无在售挂单，可随时点击「核价」重查`
}

function onSortChange({ prop, order } = {}) {
  sortState.prop = order ? String(prop || '') : ''
  sortState.order = order || ''
}

function applyThresholdSelection() {
  const { minChaos } = resolveBeastThresholdChaos({
    preset: thresholdPreset.value,
    customValue: customThresholdValue.value,
    customUnit: customThresholdUnit.value,
    chaosPerDivine: effectiveChaosPerDivine.value
  })
  selectedIds.value = selectBeastIdsByThreshold(items.value, minChaos)
}

function onThresholdPresetChange() {
  hasManualSelection.value = false
  applyThresholdSelection()
}

function toggleRowSelection(beastId, checked) {
  hasManualSelection.value = true
  const next = new Set(selectedIds.value)
  if (checked) next.add(beastId)
  else next.delete(beastId)
  selectedIds.value = [...next]
}

function toggleSelectVisible(checked) {
  hasManualSelection.value = true
  const next = new Set(selectedIds.value)
  for (const row of sortedRows.value) {
    if (checked) next.add(row.id)
    else next.delete(row.id)
  }
  selectedIds.value = [...next]
}

function selectAllPriced() {
  hasManualSelection.value = true
  selectedIds.value = items.value.filter((item) => item.isPriced).map((item) => item.id)
}

function clearSelection() {
  hasManualSelection.value = true
  selectedIds.value = []
}

function applySingleQuoteToItem(beastId, quote) {
  if (!beastId || !quote || !(Number(quote.chaosValue) > 0)) return
  const index = items.value.findIndex((item) => item.id === beastId)
  if (index < 0) return
  const current = items.value[index]
  const next = {
    ...current,
    isPriced: true,
    isNoListings: false,
    chaosValue: Number(quote.chaosValue),
    divineValue: quote.divineValue ?? (effectiveChaosPerDivine.value > 0
      ? Number((Number(quote.chaosValue) / effectiveChaosPerDivine.value).toFixed(2))
      : null),
    listingCount: quote.listingCount ?? current.listingCount,
    totalListings: quote.totalListings ?? current.totalListings,
    sellerCount: quote.listingCount ?? current.sellerCount,
    icon: quote.icon || current.icon,
    tradeUrl: quote.tradeUrl || current.tradeUrl,
    priceSource: 'trade',
    provider: quote.provider || `${props.serverId}-trade`,
    checkedAt: quote.updatedAt || new Date().toISOString(),
    expiresAt: '',
    emptyCount: 0,
    updatedAt: quote.updatedAt || new Date().toISOString()
  }
  items.value.splice(index, 1, next)
  delete rowErrors[beastId]
}

function applyNoListingToItem(beastId, noListing) {
  if (!beastId || !noListing) return
  const index = items.value.findIndex((item) => item.id === beastId)
  if (index < 0) return
  const current = items.value[index]
  const checkedAt = String(noListing.checkedAt || new Date().toISOString())
  const next = {
    ...current,
    isPriced: false,
    isNoListings: true,
    chaosValue: null,
    divineValue: null,
    listingCount: 0,
    totalListings: 0,
    sellerCount: 0,
    confidence: 'no_listings',
    priceSource: 'no_listings',
    provider: noListing.provider || `${props.serverId}-trade`,
    checkedAt,
    expiresAt: String(noListing.expiresAt || ''),
    emptyCount: Number(noListing.emptyCount) || 1,
    updatedAt: checkedAt
  }
  items.value.splice(index, 1, next)
  delete rowErrors[beastId]
}

async function loadSnapshot({ forceRefresh = false } = {}) {
  if (forceRefresh && loadingSnapshot.value) return
  const startedAt = Date.now()
  const hadData = pricedCount.value > 0
  loadingSnapshot.value = true
  snapshotError.value = ''

  try {
    const res = await electronApi.beastMarket.getSnapshot({
      league: props.authLeague,
      forceRefresh
    })
    if (forceRefresh) {
      await ensureMinLoadingDuration(startedAt)
    }
    if (isUnmounted) return
    if (!res?.success) {
      const msg = formatValuableBasesError(res?.error, '加载野兽行情失败')
      snapshotError.value = msg
      if (forceRefresh) {
        const feedback = buildMarketRefreshFeedback({}, {
          ok: false,
          hasCachedData: hadData,
          sourceLabel: isInternational.value ? 'poe.ninja' : '国服价格库',
          errorMessage: msg
        })
        ElMessage[feedback.type](feedback.message)
      }
      return
    }

    const data = res.data || {}
    if (Array.isArray(data.items) && data.items.length) {
      items.value = data.items
    }
    snapshotMeta.league = String(data.league || '')
    snapshotMeta.provider = String(data.provider || '')
    snapshotMeta.chaosPerDivine = Number(data.chaosPerDivine) || 0
    snapshotMeta.updatedAt = String(data.updatedAt || '')
    snapshotMeta.fromCache = Boolean(data.fromCache)
    snapshotMeta.stale = Boolean(data.stale)
    snapshotMeta.warnings = Array.isArray(data.warnings) ? data.warnings : []

    emit('rate-change', { chaosPerDivine: snapshotMeta.chaosPerDivine })

    if (!hasManualSelection.value) {
      applyThresholdSelection()
    }

    if (forceRefresh) {
      const feedback = buildMarketRefreshFeedback(data, {
        ok: true,
        hasCachedData: hadData || pricedCount.value > 0,
        sourceLabel: isInternational.value ? 'poe.ninja' : '国服价格库',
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
    if (forceRefresh) {
      await ensureMinLoadingDuration(startedAt)
    }
    if (isUnmounted) return
    const msg = formatValuableBasesError(error, '加载野兽行情失败')
    snapshotError.value = msg
  } finally {
    loadingSnapshot.value = false
  }
}

async function checkSingleBeast(row) {
  recordFeatureUsage('valuable_bases', { throttleMs: 30_000 })
  const next = new Set(checkingIds.value)
  next.add(row.id)
  checkingIds.value = next
  delete rowErrors[row.id]

  try {
    const res = await electronApi.beastMarket.checkPrice({
      beastId: row.id,
      league: effectiveLeague.value,
      force: true,
      chaosPerDivine: effectiveChaosPerDivine.value
    })
    if (!res?.success) {
      const classified = classifyMarketQuoteError(res?.error, '野兽核价失败')
      rowErrors[row.id] = classified
      ElMessage.warning(classified.message)
      return
    }
    const quote = res.data?.quote
    if (quote) {
      applySingleQuoteToItem(row.id, quote)
      if (!hasManualSelection.value) {
        applyThresholdSelection()
      }
      ElMessage.success(`${primaryBeastName(row)} 本服实价：${formatPrimaryPrice(quote.chaosValue, effectiveChaosPerDivine.value, props.priceUnit)}`)
    } else if (res.data?.noListing) {
      applyNoListingToItem(row.id, res.data.noListing)
      if (!hasManualSelection.value) {
        applyThresholdSelection()
      }
      ElMessage.info(`${primaryBeastName(row)}：${res.data.noListing.message || '当前暂无在售挂单'}`)
    }
  } catch (error) {
    const classified = classifyMarketQuoteError(error, '野兽核价失败')
    rowErrors[row.id] = classified
    ElMessage.warning(classified.message)
  } finally {
    const after = new Set(checkingIds.value)
    after.delete(row.id)
    checkingIds.value = after
  }
}

async function runBatchCheck({ beastIds = [], mode = 'hot-missing', force = false } = {}) {
  recordFeatureUsage('valuable_bases', { throttleMs: 30_000 })
  batchProgress.running = true
  batchProgress.current = 0
  batchProgress.total = beastIds.length || (force ? HOT_BEAST_IDS.length : hotMissingCount.value)
  batchProgress.currentTitle = '准备核价队列…'
  batchProgress.waitSeconds = 0

  try {
    const res = await electronApi.beastMarket.batchCheck({
      beastIds,
      mode,
      league: effectiveLeague.value,
      force,
      chaosPerDivine: effectiveChaosPerDivine.value
    })
    if (!res?.success) {
      const classified = classifyMarketQuoteError(res?.error, '批量核价失败')
      ElMessage.warning(classified.message)
      return
    }
    const data = res.data || {}
    for (const [id, quote] of Object.entries(data.results || {})) {
      applySingleQuoteToItem(id, quote)
    }
    for (const [id, noListing] of Object.entries(data.noListings || {})) {
      applyNoListingToItem(id, noListing)
    }
    for (const [id, err] of Object.entries(data.errors || {})) {
      rowErrors[id] = classifyMarketQuoteError(err, '野兽核价失败')
    }
    if (!hasManualSelection.value) {
      applyThresholdSelection()
    }
    if (data.cancelled) {
      ElMessage.info(`已取消批量核价（已完成 ${data.completed}/${data.total} 只）`)
    } else {
      const okCount = Object.keys(data.results || {}).length
      const emptyCount = Object.keys(data.noListings || {}).length
      const errCount = Object.keys(data.errors || {}).length
      const parts = [`更新 ${okCount} 只`]
      if (emptyCount) parts.push(`${emptyCount} 只暂无挂单`)
      if (errCount) parts.push(`失败 ${errCount} 只`)
      ElMessage.success(`野兽核价完成：${parts.join('，')}`)
    }
  } catch (error) {
    ElMessage.warning(formatValuableBasesError(error, '批量核价失败'))
  } finally {
    batchProgress.running = false
    batchProgress.waitSeconds = 0
  }
}

function startBatchCheckHot() {
  if (hotMissingCount.value > 0) {
    void runBatchCheck({ mode: 'hot-missing', force: false })
  } else {
    void runBatchCheck({ beastIds: [...HOT_BEAST_IDS], mode: 'explicit', force: true })
  }
}

function startBatchCheckSelected() {
  if (!selectedIds.value.length) return
  void runBatchCheck({ beastIds: [...selectedIds.value], mode: 'explicit', force: true })
}

async function cancelBatchCheck() {
  await electronApi.beastMarket.cancelBatchCheck()
}

async function openBeastTrade(row) {
  const next = new Set(openingTradeIds.value)
  next.add(row.id)
  openingTradeIds.value = next
  try {
    const res = await electronApi.beastMarket.openTrade({
      beastId: row.id,
      league: effectiveLeague.value,
      tradeUrl: row.tradeUrl || ''
    })
    if (!res?.success) {
      const classified = classifyMarketQuoteError(res?.error, '无法打开市集页面')
      ElMessage.warning(classified.message)
    }
  } catch (error) {
    ElMessage.warning(formatValuableBasesError(error, '无法打开市集页面'))
  } finally {
    const after = new Set(openingTradeIds.value)
    after.delete(row.id)
    openingTradeIds.value = after
  }
}

async function copyRegex() {
  if (!regexResult.value.regex) return
  try {
    await electronApi.clipboard.writeText(regexResult.value.regex)
    recordFeatureUsage('regex_generator', { throttleMs: 10_000 })
    ElMessage.success(regexMode.value === 'clear' ? '已复制清低价排除正则' : '已复制留高价野兽正则')
  } catch (error) {
    ElMessage.error(`复制失败：${error?.message || '无法访问剪贴板'}`)
  }
}

function syncToBeastRegex() {
  if (!selectedIds.value.length) return
  try {
    if (!featureModulesStore.isEnabled('regex') && featureModulesStore.isSupported('regex')) {
      featureModulesStore.enable('regex')
    }
    const synced = syncBeastSelectionToRegexStore({
      selectedIds: selectedIds.value,
      mode: regexMode.value,
      presetStore: regexPresetStore,
      language: regexLanguage.value
    })
    recordFeatureUsage('regex_generator', { throttleMs: 10_000 })
    ElMessage.success(`已同步 ${synced.count} 只野兽至预设「${synced.presetName}」`)
    void router.push({ path: '/regex', query: { tab: 'beast' } })
  } catch (error) {
    ElMessage.error(error?.message || '同步野兽正则失败')
  }
}

watch(() => props.authLeague, (next, prev) => {
  if (next && next !== prev) {
    void loadSnapshot({ forceRefresh: false })
  }
})

onMounted(() => {
  unsubscribeBatchProgress = electronApi.beastMarket.onBatchProgress((progress) => {
    if (!progress) return
    batchProgress.running = Boolean(progress.running)
    batchProgress.current = Number(progress.current) || 0
    batchProgress.total = Number(progress.total) || 0
    batchProgress.currentTitle = String(progress.currentTitle || '')
    batchProgress.waitSeconds = Number(progress.waitSeconds) || 0
    if (progress.lastResult?.id && progress.lastResult.quote) {
      applySingleQuoteToItem(progress.lastResult.id, progress.lastResult.quote)
    }
    if (progress.lastNoListing?.id && progress.lastNoListing.noListing) {
      applyNoListingToItem(progress.lastNoListing.id, progress.lastNoListing.noListing)
    }
    if (progress.lastError?.id && progress.lastError.error) {
      rowErrors[progress.lastError.id] = classifyMarketQuoteError(progress.lastError.error, '野兽核价失败')
    }
  })

  void loadSnapshot({ forceRefresh: false })
})

onUnmounted(() => {
  isUnmounted = true
  if (cooldownTimer) clearInterval(cooldownTimer)
  unsubscribeBatchProgress?.()
})
</script>

<style scoped lang="less">
.beast-market-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bm-toolbar-card,
.bm-regex-card,
.bm-table-card {
  border-color: var(--border-base);
  background: var(--bg-primary);
}

.bm-toolbar-card :deep(.el-card__body),
.bm-regex-card :deep(.el-card__body) {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bm-table-card :deep(.el-card__body) {
  padding: 0;
}

.bm-status-row,
.bm-regex-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  flex-wrap: wrap;
}

.bm-status-row__left,
.bm-status-row__right,
.bm-regex-controls__left,
.bm-regex-controls__right,
.bm-threshold-group,
.bm-quick-select {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bm-label {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.bm-muted {
  font-size: 12px;
  color: var(--text-secondary);
}

.bm-compact-alert {
  padding: 6px 10px;
}

.bm-batch-progress {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--border-base);
}

.bm-batch-progress__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-secondary);
}

.bm-rate-wait-pill {
  padding: 2px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, #f59e0b 18%, transparent);
  color: #f59e0b;
  font-size: 11px;
}

.bm-custom-threshold-input {
  width: 84px;
}

.bm-unit-select {
  width: 60px;
}

.bm-regex-preview-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.bm-regex-input {
  flex: 1 1 320px;
  min-width: 220px;

  :deep(.el-input__inner) {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 12px;
  }
}

.bm-regex-mode-hint {
  font-size: 12px;
  color: var(--text-secondary);
  flex: 0 1 auto;
}

.bm-soft-warning {
  padding: 6px 10px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--el-color-warning);
  background: color-mix(in srgb, var(--el-color-warning) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--el-color-warning) 28%, transparent);
}

.bm-regex-warnings {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bm-filter-bar {
  display: flex;
  align-items: center;
  gap: 10px 12px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-base);
}

.bm-search-input {
  width: 220px;
}

.bm-family-select {
  width: 116px;
}

.bm-table {
  width: 100%;

  :deep(.el-table__cell) {
    padding: 7px 0;
  }

  :deep(.cell) {
    padding-left: 8px;
    padding-right: 8px;
  }

  :deep(.bm-action-col .cell) {
    overflow: visible;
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

.bm-name-cell {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.bm-icon-box {
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  border-radius: 6px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-base);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.bm-icon-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  padding: 2px;
  box-sizing: border-box;
}

.bm-icon-badge {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
}

.bm-name-cell__text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.bm-name-cell__head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.bm-name-cell__main {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.3;
}

.bm-hot-tag {
  height: 18px;
  line-height: 16px;
  padding: 0 5px;
  font-size: 11px;
}

.bm-name-cell__sub {
  font-size: 11px;
  color: var(--text-secondary);
  line-height: 1.25;
}

.bm-price-cell,
.bm-trend-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  line-height: 1.3;
}

.bm-price-cell__primary {
  font-size: 13px;
  color: var(--text-primary);
}

.bm-price-cell__sub,
.bm-trend-cell__count {
  font-size: 11px;
  color: var(--text-secondary);
}

.bm-unpriced-cell {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.bm-trend-up {
  color: #34d399;
  font-weight: 600;
}

.bm-trend-down {
  color: #f87171;
  font-weight: 600;
}

.bm-source-cell {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.bm-row-error {
  margin-top: 2px;
  font-size: 11px;
  color: var(--el-color-danger);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 116px;
}

.bm-compact-btn {
  padding-left: 8px;
  padding-right: 8px;
}

.mono-num {
  font-variant-numeric: tabular-nums;
}
</style>
