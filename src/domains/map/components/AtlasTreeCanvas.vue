<template>
  <div
    ref="containerRef"
    class="atlas-canvas-shell"
    :class="{ 'is-readonly': readonly, 'is-panning': isDragging }"
  >
    <canvas
      ref="canvasRef"
      class="atlas-canvas-el"
      @wheel.prevent="handleWheel"
      @pointerdown="handlePointerDown"
      @pointermove="handlePointerMove"
      @pointerup="handlePointerUp"
      @pointercancel="handlePointerCancel"
      @pointerleave="handlePointerLeave"
      @contextmenu.prevent="handleContextMenu"
    />

    <!-- 仅交互模式显示的顶部极简搜索与操作浮条 -->
    <div v-if="!readonly" class="canvas-hud-top">
      <div class="canvas-search-box">
        <el-input
          v-model="searchQuery"
          size="small"
          clearable
          :placeholder="lang === 'en' ? 'Search node / stat / variant...' : '搜索节点名 / 词缀 / 变体...'"
          @keyup.enter="focusNextSearchResult"
        >
          <template #prefix>
            <el-icon><Search /></el-icon>
          </template>
        </el-input>
        <div v-if="searchResults.length > 0" class="canvas-search-nav">
          <span class="search-count">{{ searchCursor + 1 }}/{{ searchResults.length }}</span>
          <el-button size="small" text @click="focusPrevSearchResult" title="上一个匹配">
            <el-icon><ArrowUp /></el-icon>
          </el-button>
          <el-button size="small" text @click="focusNextSearchResult" title="下一个匹配">
            <el-icon><ArrowDown /></el-icon>
          </el-button>
        </div>
        <span v-else-if="searchQuery.trim()" class="search-empty">0</span>
      </div>

      <div class="canvas-hud-right">
        <div v-if="excludedNodeIds.length > 0" class="canvas-excluded-chip">
          <span class="canvas-excluded-chip__dot" aria-hidden="true" />
          <span class="canvas-excluded-chip__text">
            {{ lang === 'en' ? `Excluded ${excludedNodeIds.length}` : `已排除 ${excludedNodeIds.length} 点` }}
          </span>
          <button
            type="button"
            class="canvas-excluded-chip__clear"
            @click="emit('clear-excluded')"
          >
            {{ lang === 'en' ? 'Clear' : '清空' }}
          </button>
        </div>

        <div class="canvas-controls-group">
          <el-button size="small" @click="zoomBy(1.25)" title="放大">
            <el-icon><ZoomIn /></el-icon>
          </el-button>
          <el-button size="small" @click="zoomBy(0.8)" title="缩小">
            <el-icon><ZoomOut /></el-icon>
          </el-button>
          <el-button size="small" @click="fitToView" title="适配居中">
            <el-icon><FullScreen /></el-icon>
          </el-button>
          <el-button size="small" :disabled="!canUndo" @click="emit('undo')" title="撤销上一步">
            <el-icon><RefreshLeft /></el-icon>
          </el-button>
          <el-button size="small" :disabled="allocatedNodeIds.length === 0" @click="emit('clear')" title="清空盘面（保留起点）">
            <el-icon><Delete /></el-icon>
          </el-button>
        </div>
      </div>
    </div>

    <!-- 节点悬停提示卡 -->
    <div
      v-if="hoveredTooltip && !activeVariantNode"
      class="node-tooltip"
      :class="{
        'is-readonly-tip': readonly,
        'has-readonly-variant': readonly && hoveredTooltip.isVariant
      }"
      :style="tooltipStyle"
    >
      <div class="node-tooltip__header">
        <span class="node-tooltip__name">{{ hoveredTooltip.name }}</span>
        <span v-if="hoveredTooltip.kindLabel" class="node-tooltip__badge" :class="`is-${hoveredTooltip.kind}`">
          {{ hoveredTooltip.kindLabel }}
        </span>
      </div>

      <!-- 迷你参考窗只读模式：多选变体大点直接醒目展示当前方案已选具体变体 -->
      <div v-if="readonly && hoveredTooltip.isVariant" class="node-tooltip__readonly-variant">
        <template v-if="hoveredTooltip.selectedVariantSummary">
          <div class="node-tooltip__readonly-selected">
            <span class="node-tooltip__readonly-label">{{ lang === 'en' ? 'Selected:' : '已选：' }}</span>
            <strong class="node-tooltip__readonly-value">{{ hoveredTooltip.selectedVariantSummary.label }}</strong>
          </div>
          <div
            v-if="hoveredTooltip.selectedVariantSummary.detailLines.length"
            class="node-tooltip__readonly-detail"
          >
            <div v-for="(line, idx) in hoveredTooltip.selectedVariantSummary.detailLines" :key="idx">{{ line }}</div>
          </div>
        </template>
        <div v-else class="node-tooltip__readonly-unselected">
          {{ lang === 'en'
            ? `Unallocated (${hoveredTooltip.variantCount} options)`
            : `未点亮（共 ${hoveredTooltip.variantCount} 项可选变体）` }}
        </div>
      </div>

      <div v-if="!readonly && hoveredTooltip.secondaryName" class="node-tooltip__sub">
        {{ hoveredTooltip.secondaryName }} · {{ hoveredTooltip.categoryName }}
      </div>
      <template v-if="!readonly">
        <div v-if="hoveredTooltip.isExcluded" class="node-tooltip__excluded-banner">
          {{ lang === 'en'
            ? 'Excluded (avoided on re-solve · Right-click to clear)'
            : '已排除（重算时避开 · 右键取消排除）' }}
        </div>
        <ul v-if="hoveredTooltip.stats.length" class="node-tooltip__stats">
          <li v-for="(line, idx) in hoveredTooltip.stats" :key="idx">{{ line }}</li>
        </ul>
        <div v-if="hoveredTooltip.selectedEffect" class="node-tooltip__variant">
          <div class="node-tooltip__variant-head">
            <span class="node-tooltip__variant-title">
              {{ lang === 'en' ? 'Selected Variant' : '当前已选变体' }}
            </span>
            <span v-if="hoveredTooltip.selectedPriceText" class="node-tooltip__variant-price">
              <span>{{ hoveredTooltip.selectedPriceText }}</span>
              <span
                v-if="hoveredTooltip.selectedIsRecommended"
                class="node-tooltip__best-tag"
                :class="{ 'is-block': hoveredTooltip.selectionMode === 'min' }"
              >
                {{ hoveredTooltip.recommendedBadgeLabel }}
              </span>
            </span>
          </div>
          <div v-for="(line, idx) in hoveredTooltip.selectedEffect.stats" :key="idx" class="node-tooltip__variant-line">
            {{ line }}
          </div>
          <div v-if="hoveredTooltip.recommendedHint" class="node-tooltip__market-hint">
            {{ hoveredTooltip.recommendedHint }}
          </div>
        </div>
        <div v-else-if="hoveredTooltip.isVariant" class="node-tooltip__variant-hint">
          <div>
            {{ lang === 'en'
              ? `Multi-choice variant (${hoveredTooltip.variantCount} options) · Click to preview & pick`
              : `多选变体大点（共 ${hoveredTooltip.variantCount} 项）· 左键预览并选择变体` }}
          </div>
          <div v-if="hoveredTooltip.recommendedHint" class="node-tooltip__market-hint">
            {{ hoveredTooltip.recommendedHint }}
          </div>
        </div>
        <div v-if="hoveredTooltip.reminderText.length" class="node-tooltip__reminder">
          {{ hoveredTooltip.reminderText.join(' ') }}
        </div>
        <div class="node-tooltip__footer">
          <span v-if="hoveredTooltip.isStart">{{ lang === 'en' ? 'Atlas Start Point' : '异界天赋起点（固定）' }}</span>
          <span v-else-if="hoveredTooltip.isExcluded" class="is-excluded">
            {{ hoveredTooltip.isVariant
              ? (lang === 'en'
                ? 'Click to preview variants · Right-click to unexclude'
                : '左键预览变体（选中即解除排除并点亮）· 右键取消排除')
              : hoverPath.length > 0
                ? (lang === 'en'
                  ? `Click to unexclude & allocate (+${hoverPath.length} pts) · Right-click to unexclude`
                  : `左键解除排除并点亮（+${hoverPath.length} 点）· 右键取消排除`)
                : (lang === 'en'
                  ? 'Blocked by other excluded nodes · Right-click to unexclude'
                  : '路径被其他排除节点阻断 · 右键取消排除') }}
          </span>
          <span v-else-if="hoveredTooltip.isAllocated">
            {{ hoveredTooltip.isVariant
              ? (lang === 'en' ? 'Allocated · Click to switch/unallocate · Right-click to exclude' : '已点亮 · 左键切换变体或取消 · 右键排除')
              : (lang === 'en' ? 'Allocated · Click to unallocate · Right-click to exclude' : '已点亮 · 左键取消（自动清理断连分支）· 右键排除') }}
          </span>
          <span v-else-if="hoverPath.length > 0" class="is-preview">
            {{ hoveredTooltip.isVariant
              ? (lang === 'en'
                ? `Click to preview variants (allocate +${hoverPath.length} pts on pick) · Right-click to exclude`
                : `左键查看变体（选中后点亮 +${hoverPath.length} 点）· 右键排除`)
              : (lang === 'en'
                ? `Click to allocate (+${hoverPath.length} pts) · Right-click to exclude`
                : `左键自动补齐路径点亮（+${hoverPath.length} 点）· 右键排除`) }}
          </span>
          <span v-else-if="hoveredTooltip.isUnreachable" class="is-excluded">
            {{ lang === 'en' ? 'Unreachable (blocked by excluded nodes)' : '路径被已排除节点阻断，无法连通' }}
          </span>
        </div>
      </template>
    </div>

    <!-- 33 变体大点紧凑子选项面板（仅交互模式；未点亮时纯预览零误选） -->
    <div
      v-if="!readonly && activeVariantNode"
      class="variant-popover"
      :class="{
        'is-priced': Boolean(activeVariantMarket),
        'is-preview': !activeVariantIsAllocated
      }"
      :style="variantPopoverStyle"
      @pointerdown.stop
      @wheel.stop
    >
      <div class="variant-popover__header">
        <div class="variant-popover__title">
          <strong>{{ activeVariantDisplay.name }}</strong>
          <span class="variant-popover__tag" :class="{ 'is-preview': !activeVariantIsAllocated }">
            {{ activeVariantIsAllocated
              ? (lang === 'en' ? 'Variant' : '变体选择')
              : (lang === 'en' ? 'Preview' : '未点亮 · 预览') }}
          </span>
        </div>
        <button type="button" class="variant-popover__close" aria-label="关闭变体面板" @click="closeVariantPopover">×</button>
      </div>
      <div v-if="activeVariantDisplay.stats.length" class="variant-popover__base">
        <div v-for="(line, idx) in activeVariantDisplay.stats" :key="idx">{{ line }}</div>
      </div>
      <div v-if="showActiveMarketBar" class="variant-popover__market-bar">
        <span class="variant-popover__market-meta">{{ activeVariantMarketMetaText }}</span>
        <button
          type="button"
          class="variant-popover__refresh-btn"
          :disabled="isMarketRefreshing"
          @click="emit('refresh-market')"
        >
          {{ isMarketRefreshing
            ? (lang === 'en' ? 'Updating...' : '刷新中...')
            : (lang === 'en' ? 'Refresh' : '刷新行情') }}
        </button>
      </div>
      <div class="variant-popover__list">
        <button
          v-for="opt in activeVariantOptions"
          :key="opt.effect"
          type="button"
          class="variant-option-btn"
          :disabled="!activeVariantIsAllocated && activeVariantPathCost === null"
          :class="{
            'is-selected': activeVariantSelectedEffectId === opt.effect,
            'is-recommended': opt.isRecommended
          }"
          @click="selectVariantOption(opt.effect)"
        >
          <span class="variant-option-btn__dot" />
          <span class="variant-option-btn__text">{{ opt.stats.join('；') }}</span>
          <span v-if="opt.priceText" class="variant-option-btn__market" :title="opt.priceTooltip">
            <span class="variant-option-btn__price">{{ opt.priceText }}</span>
            <span
              v-if="opt.isRecommended"
              class="variant-option-btn__best"
              :class="{ 'is-block': activeVariantMarket?.selectionMode === 'min' }"
            >
              {{ opt.recommendedLabel }}
            </span>
          </span>
        </button>
      </div>
      <div class="variant-popover__actions">
        <el-button
          v-if="activeVariantIsAllocated"
          size="small"
          type="danger"
          plain
          @click="unallocateActiveVariant"
        >
          {{ lang === 'en' ? 'Unallocate Node' : '取消此节点' }}
        </el-button>
        <span v-else class="variant-popover__preview-hint">
          {{ activeVariantPathCost !== null
            ? (lang === 'en' ? `Pick one to allocate (+${activeVariantPathCost} pts)` : `点击选项即点亮（+${activeVariantPathCost} 点）`)
            : (lang === 'en' ? 'Blocked by excluded nodes' : '被其他排除节点阻断，无法点亮') }}
        </span>
        <div class="variant-popover__actions-right">
          <el-button
            v-if="canRestoreMarketRecommended && (activeVariantIsAllocated || activeVariantPathCost !== null)"
            size="small"
            type="warning"
            plain
            @click="applyMarketRecommended"
          >
            {{ activeVariantMarket?.selectionMode === 'min'
              ? (lang === 'en' ? 'Block Lowest' : '按最低价屏蔽')
              : (lang === 'en' ? 'Pick Highest' : '按当前最高价选') }}
          </el-button>
          <el-button size="small" @click="closeVariantPopover">
            {{ activeVariantIsAllocated
              ? (lang === 'en' ? 'Done' : '完成')
              : (lang === 'en' ? 'Close' : '关闭') }}
          </el-button>
        </div>
      </div>
    </div>

    <!-- 加载态遮罩 -->
    <div v-if="loadingSprites" class="canvas-loading-badge">
      {{ lang === 'en' ? 'Loading 3.30 Atlas sprites...' : '正在加载 3.30 异界高清贴图...' }}
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { ArrowDown, ArrowUp, Delete, FullScreen, RefreshLeft, Search, ZoomIn, ZoomOut } from '@element-plus/icons-vue'
import {
  findShortestPath,
  getNodeDisplayText,
  getVariantEffectSummary,
  searchAtlasNodes
} from '@/utils/atlasTree/graph.js'
import { isPriceableVariantNode } from '@/utils/atlasTree/variantPricing.js'
import { loadAtlasSpritesAsync } from '@/utils/atlasTree/loader.js'
import {
  createStaticBackdropCache,
  hitTestAtlasNode,
  renderAtlasTreeFrame
} from '@/utils/atlasTree/canvasRenderer.js'

const DRAG_THRESHOLD_PX = 6
const MIN_SCALE = 0.025
const MAX_SCALE = 0.56

const props = defineProps({
  graph: { type: Object, default: null },
  allocatedNodeIds: { type: Array, default: () => [] },
  excludedNodeIds: { type: Array, default: () => [] },
  variants: { type: Object, default: () => ({}) },
  preferredVariants: { type: Object, default: () => ({}) },
  variantMarket: { type: Object, default: null },
  variantMarketLoading: { type: Boolean, default: false },
  lang: { type: String, default: 'zh' },
  readonly: { type: Boolean, default: false },
  canUndo: { type: Boolean, default: false }
})

const emit = defineEmits([
  'toggle-node',
  'toggle-exclude-node',
  'clear-excluded',
  'select-variant',
  'apply-market-variant',
  'refresh-market',
  'undo',
  'clear'
])

const containerRef = ref(null)
const canvasRef = ref(null)
const spritesRef = shallowRef(null)
const backdropCacheRef = shallowRef(null)
const loadingSprites = ref(false)

const viewport = reactive({ width: 0, height: 0, dpr: 1 })
const camera = reactive({ scale: 0.06, offsetX: 0, offsetY: 0 })
const hasInitializedCamera = ref(false)

// 交互状态
const isDragging = ref(false)
const hoveredNodeId = ref(null)
const hoverPointer = reactive({ x: 0, y: 0 })
const activeVariantNodeId = ref(null)
const variantAnchor = reactive({ x: 0, y: 0 })

// 搜索与外部焦点状态
const searchQuery = ref('')
const searchCursor = ref(0)
const focusedNodeId = ref(null)

let pointerDownInfo = null
let rafId = null
let resizeObserver = null
let unmounted = false

const allocatedSet = computed(() => new Set((props.allocatedNodeIds || []).map(String)))
const excludedSet = computed(() => new Set((props.excludedNodeIds || []).map(String)))

function getEffectiveExcludedForTarget(targetId) {
  if (excludedSet.value.size === 0) return null
  if (!excludedSet.value.has(targetId)) return excludedSet.value
  const next = new Set(excludedSet.value)
  next.delete(targetId)
  return next.size > 0 ? next : null
}

const searchResults = computed(() => {
  if (props.readonly || !props.graph || !searchQuery.value.trim()) return []
  return searchAtlasNodes(props.graph, searchQuery.value, props.lang)
})

const searchMatchSet = computed(() => {
  if (!searchResults.value.length) return null
  return new Set(searchResults.value.map((r) => r.id))
})

const hoverPath = computed(() => {
  if (props.readonly || !props.graph || !hoveredNodeId.value) return []
  const id = hoveredNodeId.value
  if (id === props.graph.startNodeId || allocatedSet.value.has(id)) return []
  return findShortestPath(props.graph, allocatedSet.value, id, getEffectiveExcludedForTarget(id)) || []
})

const KIND_LABELS = {
  zh: { start: '起点', keystone: '基石', notable: '核心大点', wormhole: '跳跃点', normal: '小点' },
  en: { start: 'Start', keystone: 'Keystone', notable: 'Notable', wormhole: 'Wormhole', normal: 'Small' }
}

function buildOptionPriceTooltip(optMarket, isEn) {
  if (!optMarket) return ''
  const parts = []
  const firstSample = optMarket.sampleItems?.[0]
  if (firstSample) {
    const sampleName = isEn ? (firstSample.nameEn || firstSample.name) : firstSample.name
    if (sampleName) parts.push(sampleName)
  }
  const unitText = isEn ? optMarket.unitDisplayTextEn : optMarket.unitDisplayText
  if (unitText) parts.push(unitText)
  const basis = isEn ? optMarket.basisLabelEn : optMarket.basisLabel
  if (basis && !parts.length) parts.push(basis)
  return parts.join(' · ')
}

function getRecommendedBadgeLabel(selectionMode, isEn) {
  if (selectionMode === 'min') {
    return isEn ? 'Block' : '推荐屏蔽'
  }
  return isEn ? 'Top' : '当前最高'
}

const hoveredTooltip = computed(() => {
  if (!props.graph || !hoveredNodeId.value) return null
  const node = props.graph.getNode(hoveredNodeId.value)
  if (!node) return null
  const isEn = props.lang === 'en'
  const isAllocated = node.isStart || allocatedSet.value.has(node.id)
  const isExcluded = !props.readonly && excludedSet.value.has(node.id)
  const rawVariantEffect = props.variants?.[node.id] ?? props.variants?.[String(node.id)] ?? props.variants?.[Number(node.id)]
  const selectedEffectId = isAllocated && rawVariantEffect != null ? rawVariantEffect : null
  const display = getNodeDisplayText(node, props.lang, selectedEffectId)
  const selectedVariantSummary = selectedEffectId != null
    ? getVariantEffectSummary(node, selectedEffectId, props.lang)
    : null
  const secondaryName = isEn ? node.name : node.nameEn
  const categoryName = isEn ? node.categoryNameEn : node.categoryName
  const kindMap = KIND_LABELS[isEn ? 'en' : 'zh']

  const nodeMarket = node.isVariant ? (props.variantMarket?.nodes?.[node.id] || null) : null
  const selectedOptMarket = nodeMarket && selectedEffectId != null
    ? (nodeMarket.options?.[String(selectedEffectId)] || null)
    : null
  const selectedPriceText = selectedOptMarket
    ? (isEn ? selectedOptMarket.displayTextEn : selectedOptMarket.displayText)
    : ''
  const selectedIsRecommended = Boolean(selectedOptMarket?.isRecommended)
  const selectionMode = nodeMarket?.selectionMode || 'max'
  const recommendedBadgeLabel = getRecommendedBadgeLabel(selectionMode, isEn)

  let recommendedHint = ''
  if (nodeMarket?.recommendedEffectId && (!isAllocated || Number(selectedEffectId) !== Number(nodeMarket.recommendedEffectId))) {
    const recEff = node.variantEffects?.find((ef) => ef.effect === Number(nodeMarket.recommendedEffectId))
    const recMarket = nodeMarket.options?.[String(nodeMarket.recommendedEffectId)]
    const recPrice = recMarket ? (isEn ? recMarket.displayTextEn : recMarket.displayText) : ''
    const recLabel = recEff
      ? (isEn ? (recEff.cleanStatsEn?.length ? recEff.cleanStatsEn : recEff.cleanStats) : recEff.cleanStats).join(' / ')
      : ''
    if (recLabel && recPrice) {
      if (selectionMode === 'min') {
        recommendedHint = isEn
          ? `Lowest (Block): ${recLabel} (${recPrice})`
          : `推荐屏蔽：${recLabel} (${recPrice})`
      } else {
        recommendedHint = isEn
          ? `Highest Market: ${recLabel} (${recPrice})`
          : `当前最高参考：${recLabel} (${recPrice})`
      }
    }
  }

  return {
    id: node.id,
    name: display.name || (node.isStart ? (isEn ? 'Atlas Start' : '异界起点') : node.id),
    secondaryName: secondaryName && secondaryName !== display.name ? secondaryName : '',
    categoryName,
    kind: node.isVariant ? 'variant' : node.kind,
    kindLabel: node.isVariant
      ? (isEn ? 'Variant Notable' : '多选变体')
      : (kindMap[node.kind] || ''),
    stats: display.stats,
    reminderText: display.reminderText,
    selectedEffect: display.selectedEffect,
    selectedVariantSummary,
    selectedPriceText,
    selectedIsRecommended,
    selectionMode,
    recommendedBadgeLabel,
    recommendedHint,
    isVariant: node.isVariant,
    variantCount: node.variantEffects?.length || 0,
    isStart: node.isStart,
    isAllocated,
    isExcluded,
    isUnreachable: !props.readonly && !isAllocated && !node.isStart && hoverPath.value.length === 0
  }
})

const tooltipStyle = computed(() => {
  const isReadonlyVariant = Boolean(props.readonly && hoveredTooltip.value?.isVariant)
  const tipW = props.readonly ? (isReadonlyVariant ? 268 : 190) : 300
  const tipH = props.readonly ? (isReadonlyVariant ? 88 : 46) : 228
  const pad = 14
  let left = hoverPointer.x + 16
  let top = hoverPointer.y + 16
  if (left + tipW > viewport.width - pad) left = Math.max(pad, hoverPointer.x - tipW - 14)
  if (top + tipH > viewport.height - pad) top = Math.max(pad, viewport.height - tipH - pad)
  return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` }
})

const activeVariantNode = computed(() => {
  if (props.readonly || !props.graph || !activeVariantNodeId.value) return null
  const node = props.graph.getNode(activeVariantNodeId.value)
  if (!node || !node.isVariant) return null
  return node
})

const activeVariantIsAllocated = computed(() => (
  Boolean(activeVariantNode.value && allocatedSet.value.has(activeVariantNode.value.id))
))

const activeVariantSelectedEffectId = computed(() => {
  if (!activeVariantNode.value || !activeVariantIsAllocated.value) return null
  const raw = props.variants?.[activeVariantNode.value.id]
  return raw != null ? Number(raw) : null
})

const activeVariantPathCost = computed(() => {
  if (!activeVariantNode.value || activeVariantIsAllocated.value || !props.graph) return 0
  const path = findShortestPath(
    props.graph,
    allocatedSet.value,
    activeVariantNode.value.id,
    getEffectiveExcludedForTarget(activeVariantNode.value.id)
  )
  return path ? path.length : null
})

const activeVariantDisplay = computed(() => {
  if (!activeVariantNode.value) return { name: '', stats: [] }
  return getNodeDisplayText(activeVariantNode.value, props.lang, activeVariantSelectedEffectId.value)
})

const activeVariantIsPriceable = computed(() => (
  activeVariantNode.value ? isPriceableVariantNode(activeVariantNode.value.id) : false
))

const activeVariantMarket = computed(() => {
  if (!activeVariantNode.value) return null
  return props.variantMarket?.nodes?.[activeVariantNode.value.id] || null
})

const isMarketRefreshing = computed(() => (
  Boolean(props.variantMarketLoading || props.variantMarket?.refreshing)
))

const showActiveMarketBar = computed(() => (
  activeVariantIsPriceable.value && Boolean(activeVariantMarket.value || isMarketRefreshing.value)
))

const activeVariantMarketMetaText = computed(() => {
  const isEn = props.lang === 'en'
  const market = activeVariantMarket.value
  const serverLabel = props.variantMarket?.serverId === 'international'
    ? (isEn ? 'Intl' : '国际服')
    : (isEn ? 'CN' : '国服')
  if (!market) {
    return isEn ? `Loading ${serverLabel} market prices...` : `正在拉取${serverLabel}行情...`
  }
  const basis = isEn ? (market.basisLabelEn || market.basisLabel) : market.basisLabel
  const league = String(props.variantMarket?.league || '').trim()
  const scope = league ? `${serverLabel}·${league}` : serverLabel
  return basis ? `${scope} · ${basis}` : (isEn ? `${scope} Market` : `${scope}参考价`)
})

const canRestoreMarketRecommended = computed(() => {
  const node = activeVariantNode.value
  const market = activeVariantMarket.value
  if (!node || !market?.recommendedEffectId) return false
  if (!activeVariantIsAllocated.value) return true
  return activeVariantSelectedEffectId.value !== Number(market.recommendedEffectId)
})

const activeVariantOptions = computed(() => {
  const node = activeVariantNode.value
  if (!node) return []
  const isEn = props.lang === 'en'
  const market = activeVariantMarket.value
  const selectionMode = market?.selectionMode || 'max'
  const recommendedLabel = getRecommendedBadgeLabel(selectionMode, isEn)
  return (node.variantEffects || []).map((ef) => {
    const optMarket = market?.options?.[String(ef.effect)] || null
    const priceText = optMarket
      ? (isEn ? optMarket.displayTextEn : optMarket.displayText)
      : ''
    return {
      effect: ef.effect,
      stats: isEn ? (ef.cleanStatsEn?.length ? ef.cleanStatsEn : ef.cleanStats) : ef.cleanStats,
      priceText,
      priceTooltip: buildOptionPriceTooltip(optMarket, isEn),
      isRecommended: Boolean(optMarket?.isRecommended),
      recommendedLabel
    }
  })
})

const variantPopoverStyle = computed(() => {
  const hasMarket = Boolean(activeVariantMarket.value)
  const popW = hasMarket ? 376 : 320
  const popH = hasMarket ? 356 : 310
  const pad = 12
  let left = variantAnchor.x + 16
  let top = variantAnchor.y - 24
  if (left + popW > viewport.width - pad) left = Math.max(pad, variantAnchor.x - popW - 16)
  if (top + popH > viewport.height - pad) top = Math.max(pad, viewport.height - popH - pad)
  if (top < 48) top = 48
  return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` }
})

function screenToWorld(sx, sy) {
  return {
    x: (sx - camera.offsetX) / camera.scale,
    y: (sy - camera.offsetY) / camera.scale
  }
}

function worldToScreen(wx, wy) {
  return {
    x: wx * camera.scale + camera.offsetX,
    y: wy * camera.scale + camera.offsetY
  }
}

function scheduleRender() {
  if (rafId != null || typeof requestAnimationFrame !== 'function') return
  rafId = requestAnimationFrame(() => {
    rafId = null
    drawFrame()
  })
}

function drawFrame() {
  const canvas = canvasRef.value
  if (!canvas || !props.graph || viewport.width <= 0 || viewport.height <= 0) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  renderAtlasTreeFrame(ctx, {
    width: viewport.width,
    height: viewport.height,
    dpr: viewport.dpr,
    graph: props.graph,
    sprites: spritesRef.value,
    backdropCache: backdropCacheRef.value,
    camera,
    allocatedSet: allocatedSet.value,
    excludedSet: excludedSet.value,
    variants: props.variants,
    hoverPath: hoverPath.value,
    hoveredNodeId: hoveredNodeId.value,
    searchMatchSet: searchMatchSet.value,
    focusedNodeId: focusedNodeId.value,
    selectedVariantNodeId: activeVariantNodeId.value,
    readonly: props.readonly,
    lang: props.lang,
    lineTextureReady: Boolean(spritesRef.value?.['atlas-line-4.webp'])
  })
}

function rebuildBackdropCache() {
  if (!props.graph || !spritesRef.value) return
  backdropCacheRef.value = createStaticBackdropCache(props.graph, spritesRef.value, {
    readonly: props.readonly
  })
  scheduleRender()
}

function fitToView() {
  if (!props.graph || viewport.width <= 0 || viewport.height <= 0) return
  const { minX, maxX, minY, maxY } = props.graph.bounds
  const worldW = (maxX - minX) + 1200
  const worldH = (maxY - minY) + 1200
  const fitScale = Math.min(viewport.width / worldW, viewport.height / worldH) * (props.readonly ? 0.96 : 0.94)
  camera.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, fitScale))
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  camera.offsetX = viewport.width / 2 - cx * camera.scale
  camera.offsetY = viewport.height / 2 - cy * camera.scale
  hasInitializedCamera.value = true
  scheduleRender()
}

function fitToAllocated() {
  if (!props.graph || viewport.width <= 0 || viewport.height <= 0) return
  const ids = props.allocatedNodeIds || []
  if (ids.length === 0) {
    fitToView()
    return
  }
  const startNode = props.graph.getNode(props.graph.startNodeId)
  let minX = startNode ? startNode.x : Infinity
  let maxX = startNode ? startNode.x : -Infinity
  let minY = startNode ? startNode.y : Infinity
  let maxY = startNode ? startNode.y : -Infinity
  for (const id of ids) {
    const node = props.graph.getNode(id)
    if (!node) continue
    if (node.x < minX) minX = node.x
    if (node.x > maxX) maxX = node.x
    if (node.y < minY) minY = node.y
    if (node.y > maxY) maxY = node.y
  }
  const pad = 1400
  const worldW = Math.max(2600, (maxX - minX) + pad * 2)
  const worldH = Math.max(2600, (maxY - minY) + pad * 2)
  const fitScale = Math.min(viewport.width / worldW, viewport.height / worldH) * 0.94
  camera.scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, fitScale))
  camera.offsetX = viewport.width / 2 - ((minX + maxX) / 2) * camera.scale
  camera.offsetY = viewport.height / 2 - ((minY + maxY) / 2) * camera.scale
  hasInitializedCamera.value = true
  scheduleRender()
}

function focusNode(nodeId, targetScale = 0.165) {
  if (!props.graph || viewport.width <= 0 || viewport.height <= 0) return
  const node = props.graph.getNode(nodeId)
  if (!node) return
  focusedNodeId.value = node.id
  camera.scale = Math.max(camera.scale, Math.min(MAX_SCALE, targetScale))
  camera.offsetX = viewport.width / 2 - node.x * camera.scale
  camera.offsetY = viewport.height / 2 - node.y * camera.scale
  scheduleRender()
}

function openVariantPopoverForNode(nodeId) {
  if (props.readonly || !props.graph) return
  const node = props.graph.getNode(nodeId)
  if (!node || !node.isVariant) return
  const screenPt = worldToScreen(node.x, node.y)
  variantAnchor.x = screenPt.x
  variantAnchor.y = screenPt.y
  activeVariantNodeId.value = node.id
  scheduleRender()
}

function closeVariantPopover() {
  activeVariantNodeId.value = null
  scheduleRender()
}

function selectVariantOption(effectId) {
  if (!activeVariantNodeId.value) return
  emit('select-variant', activeVariantNodeId.value, effectId)
  scheduleRender()
}

function applyMarketRecommended() {
  if (!activeVariantNodeId.value) return
  emit('apply-market-variant', activeVariantNodeId.value)
  scheduleRender()
}

function unallocateActiveVariant() {
  if (!activeVariantNodeId.value) return
  const id = activeVariantNodeId.value
  activeVariantNodeId.value = null
  emit('toggle-node', id)
  scheduleRender()
}

function zoomAt(factor, cx, cy) {
  const prevScale = camera.scale
  const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, prevScale * factor))
  if (Math.abs(nextScale - prevScale) < 1e-6) return
  const worldPt = screenToWorld(cx, cy)
  camera.scale = nextScale
  camera.offsetX = cx - worldPt.x * nextScale
  camera.offsetY = cy - worldPt.y * nextScale
  if (activeVariantNodeId.value) {
    const node = props.graph?.getNode(activeVariantNodeId.value)
    if (node) {
      const pt = worldToScreen(node.x, node.y)
      variantAnchor.x = pt.x
      variantAnchor.y = pt.y
    }
  }
  scheduleRender()
}

function zoomBy(factor) {
  zoomAt(factor, viewport.width / 2, viewport.height / 2)
}

function handleWheel(event) {
  const rect = canvasRef.value?.getBoundingClientRect()
  if (!rect) return
  const cx = event.clientX - rect.left
  const cy = event.clientY - rect.top
  const factor = event.deltaY < 0 ? 1.16 : 1 / 1.16
  zoomAt(factor, cx, cy)
}

function handlePointerDown(event) {
  if (event.button !== 0) return
  const rect = canvasRef.value?.getBoundingClientRect()
  if (!rect) return
  pointerDownInfo = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    lastX: event.clientX,
    lastY: event.clientY,
    moved: false,
    localX: event.clientX - rect.left,
    localY: event.clientY - rect.top
  }
  canvasRef.value?.setPointerCapture?.(event.pointerId)
}

function handlePointerMove(event) {
  const rect = canvasRef.value?.getBoundingClientRect()
  if (!rect) return
  const localX = event.clientX - rect.left
  const localY = event.clientY - rect.top
  hoverPointer.x = localX
  hoverPointer.y = localY

  if (pointerDownInfo && pointerDownInfo.pointerId === event.pointerId) {
    const totalDx = event.clientX - pointerDownInfo.startX
    const totalDy = event.clientY - pointerDownInfo.startY
    if (!pointerDownInfo.moved && Math.hypot(totalDx, totalDy) >= DRAG_THRESHOLD_PX) {
      pointerDownInfo.moved = true
      isDragging.value = true
      if (activeVariantNodeId.value) activeVariantNodeId.value = null
    }
    if (pointerDownInfo.moved) {
      camera.offsetX += event.clientX - pointerDownInfo.lastX
      camera.offsetY += event.clientY - pointerDownInfo.lastY
      pointerDownInfo.lastX = event.clientX
      pointerDownInfo.lastY = event.clientY
      hoveredNodeId.value = null
      scheduleRender()
      return
    }
  }

  const worldPt = screenToWorld(localX, localY)
  const boost = camera.scale < 0.08 ? 1.35 : 1.08
  const hit = hitTestAtlasNode(props.graph, worldPt.x, worldPt.y, boost)
  const nextHover = hit?.id || null
  if (nextHover !== hoveredNodeId.value) {
    hoveredNodeId.value = nextHover
    scheduleRender()
  }
}

function handlePointerUp(event) {
  if (!pointerDownInfo || pointerDownInfo.pointerId !== event.pointerId) return
  const info = pointerDownInfo
  pointerDownInfo = null
  isDragging.value = false
  if (canvasRef.value?.hasPointerCapture?.(event.pointerId)) {
    canvasRef.value.releasePointerCapture(event.pointerId)
  }

  if (info.moved) return

  if (props.readonly) return

  const rect = canvasRef.value?.getBoundingClientRect()
  if (!rect) return
  const localX = event.clientX - rect.left
  const localY = event.clientY - rect.top
  const worldPt = screenToWorld(localX, localY)
  const hit = hitTestAtlasNode(props.graph, worldPt.x, worldPt.y, camera.scale < 0.08 ? 1.35 : 1.08)

  if (!hit) {
    if (activeVariantNodeId.value) closeVariantPopover()
    return
  }

  if (hit.isStart) return

  // 33 个变体大点：无论已点亮还是未点亮，点击均仅打开变体选择/预览浮层，绝不提前误点亮节点
  if (hit.isVariant) {
    openVariantPopoverForNode(hit.id)
    return
  }

  if (activeVariantNodeId.value) activeVariantNodeId.value = null
  emit('toggle-node', hit.id)
}

function handleContextMenu(event) {
  if (props.readonly || !props.graph) return
  const rect = canvasRef.value?.getBoundingClientRect()
  if (!rect) return
  const localX = event.clientX - rect.left
  const localY = event.clientY - rect.top
  const worldPt = screenToWorld(localX, localY)
  const hit = hitTestAtlasNode(props.graph, worldPt.x, worldPt.y, camera.scale < 0.08 ? 1.35 : 1.08)
  if (!hit || hit.isStart) return
  if (activeVariantNodeId.value === hit.id) {
    activeVariantNodeId.value = null
  }
  emit('toggle-exclude-node', hit.id)
}

function handleKeyDown(event) {
  if (event.key === 'Escape' && activeVariantNodeId.value) {
    closeVariantPopover()
  }
}

function handlePointerCancel(event) {
  if (pointerDownInfo && pointerDownInfo.pointerId === event.pointerId) {
    pointerDownInfo = null
    isDragging.value = false
  }
}

function handlePointerLeave() {
  if (!isDragging.value && hoveredNodeId.value !== null) {
    hoveredNodeId.value = null
    scheduleRender()
  }
}

function focusNextSearchResult() {
  if (!searchResults.value.length) return
  searchCursor.value = (searchCursor.value + 1) % searchResults.value.length
  focusNode(searchResults.value[searchCursor.value].id)
}

function focusPrevSearchResult() {
  if (!searchResults.value.length) return
  searchCursor.value = (searchCursor.value - 1 + searchResults.value.length) % searchResults.value.length
  focusNode(searchResults.value[searchCursor.value].id)
}

function syncCanvasSize() {
  const el = containerRef.value
  const canvas = canvasRef.value
  if (!el || !canvas) return
  const rect = el.getBoundingClientRect()
  const w = Math.max(1, Math.floor(rect.width))
  const h = Math.max(1, Math.floor(rect.height))
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  if (w === viewport.width && h === viewport.height && dpr === viewport.dpr) return
  viewport.width = w
  viewport.height = h
  viewport.dpr = dpr
  canvas.width = Math.round(w * dpr)
  canvas.height = Math.round(h * dpr)
  canvas.style.width = `${w}px`
  canvas.style.height = `${h}px`
  if (!hasInitializedCamera.value && props.graph) {
    if (props.readonly && props.allocatedNodeIds.length > 0) fitToAllocated()
    else fitToView()
  } else {
    scheduleRender()
  }
}

watch(searchResults, (results) => {
  searchCursor.value = 0
  if (results.length > 0) {
    focusNode(results[0].id, Math.max(camera.scale, 0.145))
  } else {
    focusedNodeId.value = null
    scheduleRender()
  }
})

watch(() => props.graph, (nextGraph) => {
  if (!nextGraph) return
  if (spritesRef.value) rebuildBackdropCache()
  if (!hasInitializedCamera.value && viewport.width > 0) {
    if (props.readonly && props.allocatedNodeIds.length > 0) fitToAllocated()
    else fitToView()
  } else {
    scheduleRender()
  }
})

watch(
  [() => props.allocatedNodeIds, () => props.excludedNodeIds, () => props.variants, () => props.lang],
  ([_nextAllocated], [prevAllocated]) => {
    if (activeVariantNodeId.value) {
      const wasAllocated = Array.isArray(prevAllocated) && prevAllocated.includes(activeVariantNodeId.value)
      const isNowAllocated = allocatedSet.value.has(activeVariantNodeId.value)
      if (wasAllocated && !isNowAllocated) {
        activeVariantNodeId.value = null
      }
    }
    scheduleRender()
  },
  { deep: false }
)

onMounted(async () => {
  unmounted = false
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleKeyDown)
  }
  syncCanvasSize()
  if (typeof ResizeObserver === 'function' && containerRef.value) {
    resizeObserver = new ResizeObserver(syncCanvasSize)
    resizeObserver.observe(containerRef.value)
  }

  loadingSprites.value = true
  try {
    const sprites = await loadAtlasSpritesAsync()
    if (unmounted) return
    spritesRef.value = sprites
    if (props.graph) {
      rebuildBackdropCache()
      if (!hasInitializedCamera.value) {
        if (props.readonly && props.allocatedNodeIds.length > 0) fitToAllocated()
        else fitToView()
      }
    }
  } finally {
    if (!unmounted) loadingSprites.value = false
  }
})

onBeforeUnmount(() => {
  unmounted = true
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleKeyDown)
  }
  resizeObserver?.disconnect()
  resizeObserver = null
  if (rafId != null) cancelAnimationFrame(rafId)
  rafId = null
})

defineExpose({
  fitToView,
  fitToAllocated,
  focusNode,
  openVariantPopoverForNode,
  closeVariantPopover,
  zoomBy
})
</script>

<style scoped lang="less">
.atlas-canvas-shell {
  position: relative;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: #080b10;
  user-select: none;
  cursor: grab;

  &.is-panning {
    cursor: grabbing;
  }

  &.is-readonly {
    background: #06070a;
  }
}

.atlas-canvas-el {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
}

.canvas-hud-top {
  position: absolute;
  top: 12px;
  left: 12px;
  right: 12px;
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  pointer-events: none;
}

.canvas-search-box {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: 284px;
  max-width: 52%;
  padding: 4px 6px;
  border-radius: var(--border-radius-sm);
  border: 1px solid rgba(197, 164, 109, 0.34);
  background: rgba(14, 17, 22, 0.9);
  backdrop-filter: blur(6px);
  pointer-events: auto;
}

.canvas-search-nav {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.search-count,
.search-empty {
  font-family: var(--font-numeric);
  font-size: 12px;
  color: #d8bf92;
  padding: 0 4px;
  white-space: nowrap;
}

.search-empty {
  color: #8b939e;
}

.canvas-hud-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  pointer-events: none;
}

.canvas-excluded-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--border-radius-sm);
  border: 1px solid rgba(239, 83, 80, 0.56);
  background: rgba(34, 12, 14, 0.9);
  color: #ffc2c0;
  font-size: 12px;
  font-weight: 600;
  backdrop-filter: blur(6px);
  pointer-events: auto;
  white-space: nowrap;
}

.canvas-excluded-chip__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #ff5c5c;
  box-shadow: 0 0 6px rgba(255, 92, 92, 0.7);
  flex-shrink: 0;
}

.canvas-excluded-chip__clear {
  border: 0;
  padding: 1px 6px;
  border-radius: 3px;
  background: rgba(239, 83, 80, 0.22);
  color: #ffe2e0;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.14s ease;

  &:hover {
    background: rgba(239, 83, 80, 0.38);
  }
}

.canvas-controls-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border-radius: var(--border-radius-sm);
  border: 1px solid rgba(197, 164, 109, 0.3);
  background: rgba(14, 17, 22, 0.9);
  backdrop-filter: blur(6px);
  pointer-events: auto;

  :deep(.el-button + .el-button) {
    margin-left: 0;
  }
}

:global(html.app-light-theme .atlas-canvas-shell .canvas-search-box),
:global(html.app-light-theme .atlas-canvas-shell .canvas-controls-group) {
  background: rgba(250, 249, 246, 0.95);
  border-color: var(--border-base);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.24);
}

:global(html.app-light-theme .atlas-canvas-shell .search-count) {
  color: var(--text-primary);
}

:global(html.app-light-theme .atlas-canvas-shell .canvas-excluded-chip) {
  background: rgba(254, 242, 242, 0.96);
  border-color: rgba(220, 38, 38, 0.42);
  color: #991b1b;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.16);
}

:global(html.app-light-theme .atlas-canvas-shell .canvas-excluded-chip__clear) {
  background: rgba(220, 38, 38, 0.12);
  color: #991b1b;

  &:hover {
    background: rgba(220, 38, 38, 0.22);
  }
}

:global(html.app-light-theme .atlas-canvas-shell .search-empty) {
  color: var(--text-secondary);
}

.node-tooltip {
  position: absolute;
  z-index: 12;
  width: 300px;
  max-width: calc(100% - 24px);
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid rgba(197, 164, 109, 0.56);
  background: rgba(12, 14, 19, 0.95);
  color: #efe7d6;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6);
  pointer-events: none;
  font-size: 12px;
  line-height: 1.45;

  &.is-readonly-tip {
    width: auto;
    max-width: 240px;
    padding: 5px 9px;
    border-radius: 0;
    border-color: #846037;
    background: rgba(10, 9, 8, 0.96);

    &.has-readonly-variant {
      min-width: 170px;
      max-width: 268px;
      padding: 6px 10px;
    }
  }
}

.node-tooltip__readonly-variant {
  margin-top: 5px;
  padding-top: 5px;
  border-top: 1px solid rgba(132, 96, 55, 0.48);
}

.node-tooltip__readonly-selected {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px;
  font-size: 12px;
  line-height: 1.4;
}

.node-tooltip__readonly-label {
  color: #a8c7d8;
  font-size: 11px;
  font-weight: 600;
  flex-shrink: 0;
}

.node-tooltip__readonly-value {
  color: #8cecff;
  font-weight: 700;
}

.node-tooltip__readonly-detail {
  margin-top: 2px;
  font-size: 11px;
  color: #d6cbb2;
  line-height: 1.38;
}

.node-tooltip__readonly-unselected {
  font-size: 11px;
  color: #a69c88;
}

.node-tooltip__excluded-banner {
  margin-top: 6px;
  padding: 4px 7px;
  border-radius: 4px;
  background: rgba(239, 83, 80, 0.18);
  border: 1px solid rgba(239, 83, 80, 0.48);
  color: #ff9c9a;
  font-size: 11px;
  font-weight: 600;
}

.node-tooltip__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.node-tooltip__name {
  font-size: 13px;
  font-weight: 700;
  color: #ffe59e;
}

.node-tooltip__badge {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 11px;
  font-weight: 600;
  background: rgba(197, 164, 109, 0.16);
  color: #e6cb93;
  border: 1px solid rgba(197, 164, 109, 0.4);

  &.is-keystone {
    background: rgba(213, 108, 104, 0.2);
    color: #f4aca8;
    border-color: rgba(213, 108, 104, 0.45);
  }

  &.is-variant {
    background: rgba(82, 214, 244, 0.16);
    color: #86e6fa;
    border-color: rgba(82, 214, 244, 0.45);
  }

  &.is-wormhole {
    background: rgba(112, 156, 198, 0.2);
    color: #9ecdf7;
    border-color: rgba(112, 156, 198, 0.45);
  }
}

.node-tooltip__sub {
  margin-top: 2px;
  font-size: 11px;
  color: #98a0ab;
}

.node-tooltip__stats {
  margin: 7px 0 0;
  padding: 0;
  list-style: none;
  color: #a8c7f0;

  li + li {
    margin-top: 2px;
  }
}

.node-tooltip__variant {
  margin-top: 7px;
  padding: 6px 8px;
  border-radius: 4px;
  background: rgba(82, 214, 244, 0.1);
  border: 1px solid rgba(82, 214, 244, 0.35);
}

.node-tooltip__variant-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 2px;
}

.node-tooltip__variant-title {
  font-size: 11px;
  font-weight: 600;
  color: #86e6fa;
}

.node-tooltip__variant-price {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  font-weight: 600;
  color: #ffd982;
  white-space: nowrap;
}

.node-tooltip__best-tag {
  padding: 0 5px;
  border-radius: 3px;
  font-family: inherit;
  font-size: 10px;
  font-weight: 600;
  background: rgba(82, 196, 126, 0.22);
  color: #8bf0b0;
  border: 1px solid rgba(82, 196, 126, 0.45);

  &.is-block {
    background: rgba(235, 179, 77, 0.2);
    color: #ffd582;
    border-color: rgba(235, 179, 77, 0.45);
  }
}

.node-tooltip__variant-line {
  color: #e6f6fb;
}

.node-tooltip__market-hint {
  margin-top: 4px;
  font-size: 11px;
  color: #ffd982;
}

.node-tooltip__variant-hint {
  margin-top: 6px;
  font-size: 11px;
  color: #86e6fa;
}

.node-tooltip__reminder {
  margin-top: 6px;
  font-size: 11px;
  color: #9198a3;
  font-style: italic;
}

.node-tooltip__footer {
  margin-top: 7px;
  padding-top: 5px;
  border-top: 1px solid rgba(197, 164, 109, 0.22);
  font-size: 11px;
  color: #b5aa95;

  .is-preview {
    color: #7ee4fb;
    font-weight: 600;
  }

  .is-excluded {
    color: #ff9c9a;
    font-weight: 600;
  }
}

.variant-popover {
  position: absolute;
  z-index: 15;
  width: 320px;
  max-width: calc(100% - 24px);
  max-height: calc(100% - 64px);
  display: flex;
  flex-direction: column;
  padding: 12px;
  border-radius: var(--border-radius-md);
  border: 1px solid var(--brand-color);
  background: var(--surface-1);
  color: var(--text-primary);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);

  &.is-priced {
    width: 376px;
  }
}

.variant-popover__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.variant-popover__title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}

.variant-popover__tag {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  background: var(--el-color-primary-light-9);
  color: var(--brand-color);

  &.is-preview {
    background: var(--surface-2);
    color: var(--text-secondary);
    border: 1px solid var(--border-base);
  }
}

.variant-popover__close {
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  padding: 0 4px;

  &:hover {
    color: var(--text-primary);
  }
}

.variant-popover__base {
  margin-bottom: 8px;
  padding: 6px 8px;
  border-radius: 4px;
  background: var(--surface-2);
  font-size: 12px;
  color: var(--text-regular);
  line-height: 1.4;
}

.variant-popover__market-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 7px;
  padding: 0 2px;
  font-size: 11px;
  color: var(--text-secondary);
}

.variant-popover__market-meta {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.variant-popover__refresh-btn {
  flex-shrink: 0;
  border: 0;
  padding: 1px 4px;
  border-radius: 3px;
  background: transparent;
  color: var(--brand-color);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;

  &:hover:not(:disabled) {
    text-decoration: underline;
  }

  &:disabled {
    opacity: 0.55;
    cursor: default;
  }
}

.variant-popover__list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-y: auto;
  max-height: 236px;
  padding-right: 2px;
}

.variant-option-btn {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  border-radius: var(--border-radius-sm);
  border: 1px solid var(--border-base);
  background: var(--surface-2);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;

  &:hover:not(:disabled) {
    border-color: var(--brand-color);
    background: var(--surface-hover);
  }

  &:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  &.is-selected {
    border-color: var(--brand-color);
    background: var(--el-color-primary-light-9);
  }
}

.variant-option-btn__dot {
  width: 8px;
  height: 8px;
  margin-top: 4px;
  border-radius: 50%;
  flex-shrink: 0;
  border: 1.5px solid var(--text-secondary);
}

.variant-option-btn.is-selected .variant-option-btn__dot {
  border-color: var(--brand-color);
  background: var(--brand-color);
}

.variant-option-btn__text {
  flex: 1 1 auto;
  min-width: 0;
}

.variant-option-btn__market {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: auto;
  padding-left: 6px;
  white-space: nowrap;
}

.variant-option-btn__price {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

.variant-option-btn.is-recommended .variant-option-btn__price,
.variant-option-btn.is-selected .variant-option-btn__price {
  color: var(--text-primary);
}

.variant-option-btn__best {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.35;
  background: rgba(52, 199, 89, 0.16);
  color: #4cd97b;
  border: 1px solid rgba(52, 199, 89, 0.36);

  &.is-block {
    background: rgba(230, 162, 60, 0.16);
    color: #e6a23c;
    border-color: rgba(230, 162, 60, 0.38);
  }
}

:global(html.app-light-theme .variant-option-btn__best) {
  background: rgba(26, 143, 74, 0.12);
  color: #167a3e;
  border-color: rgba(26, 143, 74, 0.34);
}

:global(html.app-light-theme .variant-option-btn__best.is-block) {
  background: rgba(184, 110, 0, 0.12);
  color: #9e5c00;
  border-color: rgba(184, 110, 0, 0.34);
}

.variant-popover__actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--border-lighter);
}

.variant-popover__preview-hint {
  font-size: 11.5px;
  color: var(--text-secondary);
  min-width: 0;
}

.variant-popover__actions-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;

  :deep(.el-button + .el-button) {
    margin-left: 0;
  }
}

.canvas-loading-badge {
  position: absolute;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  z-index: 8;
  padding: 5px 12px;
  border-radius: 4px;
  border: 1px solid rgba(197, 164, 109, 0.4);
  background: rgba(12, 14, 19, 0.9);
  color: #e6d8bc;
  font-size: 12px;
  pointer-events: none;
}
</style>
