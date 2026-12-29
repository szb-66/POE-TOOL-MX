<template>
  <el-dialog :model-value="modelValue" class="more-features-dialog" width="min(680px, 92vw)" title="更多功能" append-to-body @update:model-value="emit('update:modelValue', $event)">
    <div class="more-toolbar">
      <el-input
        v-model="searchQuery"
        clearable
        size="small"
        class="more-search-input"
        placeholder="搜索功能名称、用途或拼音…"
        aria-label="搜索功能"
      >
        <template #prefix><el-icon><Search /></el-icon></template>
      </el-input>
      <el-button size="small" :loading="restoringDefault" @click="restoreDefaultSidebar">
        恢复默认侧边栏
      </el-button>
    </div>

    <section class="feature-section" aria-labelledby="enabled-feature-heading">
      <div class="section-header">
        <h3 id="enabled-feature-heading">已添加功能（{{ displayedEnabledFeatures.length }}）</h3>
        <span v-if="canReorder" class="section-hint">拖动排序</span>
      </div>
      <TransitionGroup
        v-if="displayedEnabledFeatures.length"
        ref="enabledGridRef"
        tag="div"
        name="feature-card-move"
        class="feature-grid"
        :class="{ 'is-dragging-grid': dragState.active }"
      >
        <article
          v-for="feature in displayedEnabledFeatures"
          :key="feature.id"
          :ref="el => setEnabledCardRef(feature.id, el)"
          class="feature-card is-enabled"
          :class="{
            'is-navigation': feature.navigation,
            'is-reorderable': canReorder,
            'is-drag-source': dragState.active && dragState.sourceId === feature.id
          }"
          :data-feature-id="feature.id"
          :tabindex="feature.navigation ? 0 : undefined"
          :role="feature.navigation ? 'button' : undefined"
          :aria-label="feature.navigation ? `打开${feature.label}` : `${feature.label}模块`"
          :title="cardTooltip(feature)"
          @pointerdown="onEnabledCardPointerDown(feature, $event)"
          @click="handleEnabledCardClick(feature)"
          @keydown.enter.prevent="openFeature(feature)"
          @keydown.space.prevent="openFeature(feature)"
        >
          <span
            v-if="canReorder"
            class="feature-drag-handle"
            aria-hidden="true"
            title="拖动调整顺序"
          >
            <svg viewBox="0 0 10 14" width="10" height="14" fill="currentColor">
              <circle cx="2.5" cy="2.5" r="1.2" />
              <circle cx="7.5" cy="2.5" r="1.2" />
              <circle cx="2.5" cy="7" r="1.2" />
              <circle cx="7.5" cy="7" r="1.2" />
              <circle cx="2.5" cy="11.5" r="1.2" />
              <circle cx="7.5" cy="11.5" r="1.2" />
            </svg>
          </span>
          <el-button class="feature-toggle" circle text type="danger" :loading="pendingId === feature.id" :aria-label="`取消添加${feature.label}`" :title="`取消添加${feature.label}`" @click.stop="removeFeature(feature)"><el-icon><Minus /></el-icon></el-button>
          <el-icon class="feature-icon"><component :is="featureIcons[feature.icon]" /></el-icon>
          <span class="feature-name">{{ feature.fullLabel || feature.label }}</span>
          <small v-if="feature.tagline" class="feature-tagline">{{ feature.tagline }}</small>
        </article>
      </TransitionGroup>
      <el-empty v-else :image-size="42" :description="searchQuery.trim() ? '没有匹配的已添加功能' : '暂无已添加功能'" />
    </section>

    <section class="feature-section" aria-labelledby="disabled-feature-heading">
      <div class="section-header">
        <h3 id="disabled-feature-heading">未添加功能（{{ filteredDisabledFeatures.length }}）</h3>
      </div>
      <div v-if="filteredDisabledFeatures.length" class="feature-grid">
        <article
          v-for="feature in filteredDisabledFeatures"
          :key="feature.id"
          class="feature-card is-disabled"
          :data-feature-id="feature.id"
          :aria-label="`${feature.label}未添加`"
          :title="feature.tagline || feature.label"
        >
          <el-button class="feature-toggle" circle text type="primary" :loading="pendingId === feature.id" :aria-label="`添加${feature.label}`" :title="`添加${feature.label}`" @click.stop="addFeature(feature)"><el-icon><Plus /></el-icon></el-button>
          <el-icon class="feature-icon"><component :is="featureIcons[feature.icon]" /></el-icon>
          <span class="feature-name">{{ feature.fullLabel || feature.label }}</span>
          <small v-if="feature.tagline" class="feature-tagline">{{ feature.tagline }}</small>
        </article>
      </div>
      <el-empty v-else :image-size="42" :description="searchQuery.trim() ? '没有匹配的未添加功能' : '全部功能均已添加'" />
    </section>

    <section v-if="filteredUnsupportedFeatures.length" class="feature-section" aria-labelledby="unsupported-feature-heading">
      <div class="section-header">
        <h3 id="unsupported-feature-heading">未适配功能</h3>
      </div>
      <div class="feature-grid">
        <article v-for="feature in filteredUnsupportedFeatures" :key="feature.id" class="feature-card is-unsupported" aria-disabled="true" :aria-label="`${feature.label}，当前服务器未适配`" :title="feature.unavailableReason">
          <el-icon class="feature-icon"><component :is="featureIcons[feature.icon]" /></el-icon>
          <span class="feature-name">{{ feature.fullLabel || feature.label }}</span>
          <small class="feature-tagline">当前服务器未适配</small>
        </article>
      </div>
    </section>

    <Teleport to="body">
      <div
        v-if="dragState.active && dragState.sourceFeature"
        class="feature-card-drag-ghost"
        :style="dragGhostStyle"
        aria-hidden="true"
      >
        <el-icon class="feature-icon"><component :is="featureIcons[dragState.sourceFeature.icon]" /></el-icon>
        <span class="feature-name">{{ dragState.sourceFeature.fullLabel || dragState.sourceFeature.label }}</span>
        <small v-if="dragState.sourceFeature.tagline" class="feature-tagline">{{ dragState.sourceFeature.tagline }}</small>
      </div>
    </Teleport>
  </el-dialog>
</template>

<script setup>
import { computed, onUnmounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Box, Coin, Connection, DataAnalysis, DataLine, DocumentChecked, FirstAidKit, Guide, MapLocation, Minus, Notebook, Operation, Plus, PriceTag, Search, SetUp, SuitcaseLine, Trophy } from '@element-plus/icons-vue'
import { useFeatureModulesStore } from '@/stores/featureModules'
import { moveFeatureId } from '@/features/featureOrder.js'
import { disableFeatureModule, enableFeatureModule, isFeatureRuntimeBusy } from '@/features/featureRuntime.js'
import { computeDefaultDisabledFeatureIds } from '@/domains/onboarding/onboardingModel.js'
import { applyDefaultFeatureLayout } from '@/domains/onboarding/onboardingStore.js'

const DRAG_ACTIVATION_DISTANCE_PX = 6
const AUTO_SCROLL_EDGE_PX = 42
const AUTO_SCROLL_MAX_STEP_PX = 12

const props = defineProps({ modelValue: { type: Boolean, default: false } })
const emit = defineEmits(['update:modelValue'])
const router = useRouter()
const featureStore = useFeatureModulesStore()
const pendingId = ref('')
const restoringDefault = ref(false)
const searchQuery = ref('')
const enabledGridRef = ref(null)
const enabledCardEls = new Map()
const dragPreviewIds = ref([])
let suppressNextClick = false
let suppressClickTimer = null
let autoScrollRaf = 0
let lastPointerClientY = 0
let lastPointerClientX = 0

const dragState = reactive({
  pending: false,
  active: false,
  pointerId: null,
  sourceId: '',
  sourceFeature: null,
  startX: 0,
  startY: 0,
  offsetX: 0,
  offsetY: 0,
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  initialOrderIds: []
})

const featureIcons = { Box, Coin, Connection, DataAnalysis, DataLine, DocumentChecked, FirstAidKit, Guide, MapLocation, Notebook, Operation, PriceTag, SetUp, SuitcaseLine, Trophy }

watch(() => props.modelValue, (open) => {
  if (!open) {
    cancelDrag()
    searchQuery.value = ''
  }
})

watch(searchQuery, () => {
  if (dragState.pending || dragState.active) cancelDrag()
})

watch(() => !searchQuery.value.trim() && !pendingId.value && !restoringDefault.value && featureStore.enabledFeatures.length > 1, (allowed) => {
  if (!allowed && (dragState.pending || dragState.active)) cancelDrag()
})

function matchesQuery(feature, q) {
  if (!q) return true
  const needle = q.toLowerCase()
  if (String(feature.label || '').toLowerCase().includes(needle)) return true
  if (String(feature.tagline || '').toLowerCase().includes(needle)) return true
  if (String(feature.id || '').toLowerCase().includes(needle)) return true
  return Array.isArray(feature.keywords) && feature.keywords.some(kw => String(kw || '').toLowerCase().includes(needle))
}

const filteredEnabledFeatures = computed(() => {
  const q = searchQuery.value.trim()
  return featureStore.enabledFeatures.filter(feature => matchesQuery(feature, q))
})

const canReorder = computed(() => (
  !searchQuery.value.trim()
  && !pendingId.value
  && !restoringDefault.value
  && featureStore.enabledFeatures.length > 1
))

const displayedEnabledFeatures = computed(() => {
  if (dragState.active && dragPreviewIds.value.length) {
    const byId = new Map(featureStore.enabledFeatures.map(item => [item.id, item]))
    const ordered = dragPreviewIds.value.map(id => byId.get(id)).filter(Boolean)
    if (ordered.length === featureStore.enabledFeatures.length) return ordered
  }
  return filteredEnabledFeatures.value
})

const filteredDisabledFeatures = computed(() => {
  const q = searchQuery.value.trim()
  return featureStore.disabledFeatures.filter(feature => matchesQuery(feature, q))
})

const filteredUnsupportedFeatures = computed(() => {
  const q = searchQuery.value.trim()
  return featureStore.unsupportedFeatures.filter(feature => matchesQuery(feature, q))
})

const dragGhostStyle = computed(() => ({
  left: `${dragState.x}px`,
  top: `${dragState.y}px`,
  width: `${dragState.width}px`,
  height: `${dragState.height}px`
}))

function cardTooltip(feature) {
  const base = feature.tagline || feature.label
  return canReorder.value ? `${base}（拖动排序）` : base
}

function setEnabledCardRef(id, el) {
  const dom = el?.$el || el
  if (dom instanceof HTMLElement) enabledCardEls.set(id, dom)
  else enabledCardEls.delete(id)
}

function getEnabledGridElement() {
  const raw = enabledGridRef.value
  const dom = raw?.$el || raw
  return dom instanceof HTMLElement ? dom : null
}

function setBodyDragCursor(active) {
  if (typeof document === 'undefined' || !document.body) return
  document.body.classList.toggle('is-dragging-feature-card', active)
}

function stopAutoScroll() {
  if (autoScrollRaf) {
    cancelAnimationFrame(autoScrollRaf)
    autoScrollRaf = 0
  }
}

function scheduleAutoScroll() {
  stopAutoScroll()
  const gridEl = getEnabledGridElement()
  const scrollContainer = gridEl?.closest?.('.el-dialog__body')
  if (!scrollContainer) return

  const tick = () => {
    if (!dragState.active) {
      autoScrollRaf = 0
      return
    }
    const rect = scrollContainer.getBoundingClientRect()
    let delta = 0
    if (lastPointerClientY < rect.top + AUTO_SCROLL_EDGE_PX) {
      const ratio = Math.min(1, (rect.top + AUTO_SCROLL_EDGE_PX - lastPointerClientY) / AUTO_SCROLL_EDGE_PX)
      delta = -Math.ceil(ratio * AUTO_SCROLL_MAX_STEP_PX)
    } else if (lastPointerClientY > rect.bottom - AUTO_SCROLL_EDGE_PX) {
      const ratio = Math.min(1, (lastPointerClientY - (rect.bottom - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX)
      delta = Math.ceil(ratio * AUTO_SCROLL_MAX_STEP_PX)
    }
    if (delta !== 0) {
      const prevTop = scrollContainer.scrollTop
      scrollContainer.scrollTop += delta
      if (scrollContainer.scrollTop !== prevTop) {
        updateDragPreviewByPointer(lastPointerClientX, lastPointerClientY)
      }
    }
    autoScrollRaf = requestAnimationFrame(tick)
  }

  autoScrollRaf = requestAnimationFrame(tick)
}

function updateDragPreviewByPointer(clientX, clientY) {
  const gridEl = getEnabledGridElement()
  if (!gridEl || !dragState.sourceId || !dragPreviewIds.value.length) return

  const gridRect = gridEl.getBoundingClientRect()
  if (
    clientX < gridRect.left - 32
    || clientX > gridRect.right + 32
    || clientY < gridRect.top - 32
    || clientY > gridRect.bottom + 32
  ) {
    return
  }

  // 使用 offsetLeft / offsetTop 计算静态槽位框，避免 TransitionGroup 位移补间动画引起命中抖动
  let targetId = ''
  let lastBox = null
  let lastId = ''

  for (const id of dragPreviewIds.value) {
    const el = enabledCardEls.get(id)
    if (!el) continue
    const left = gridRect.left + el.offsetLeft
    const top = gridRect.top + el.offsetTop
    const right = left + el.offsetWidth
    const bottom = top + el.offsetHeight
    lastBox = { left, top, right, bottom }
    lastId = id

    if (clientX >= left && clientX <= right && clientY >= top && clientY <= bottom) {
      targetId = id
      break
    }
  }

  // 若指针位于末行尾格右侧或下方留白区，落位到列表末尾
  if (!targetId && lastBox && lastId && lastId !== dragState.sourceId) {
    const pastLastRow = clientY >= lastBox.top && clientX > lastBox.right
    const belowGrid = clientY > lastBox.bottom && clientX >= gridRect.left && clientX <= gridRect.right
    if (pastLastRow || belowGrid) {
      targetId = lastId
    }
  }

  if (!targetId || targetId === dragState.sourceId) return
  const nextIds = moveFeatureId(dragPreviewIds.value, dragState.sourceId, targetId)
  if (nextIds.some((id, index) => id !== dragPreviewIds.value[index])) {
    dragPreviewIds.value = nextIds
  }
}

function attachDragListeners() {
  window.addEventListener('pointermove', onWindowPointerMove)
  window.addEventListener('pointerup', onWindowPointerUp)
  window.addEventListener('pointercancel', onWindowPointerCancel)
  window.addEventListener('keydown', onWindowKeyDown, true)
  window.addEventListener('blur', onWindowBlur)
}

function detachDragListeners() {
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('pointerup', onWindowPointerUp)
  window.removeEventListener('pointercancel', onWindowPointerCancel)
  window.removeEventListener('keydown', onWindowKeyDown, true)
  window.removeEventListener('blur', onWindowBlur)
}

function resetDragState() {
  stopAutoScroll()
  detachDragListeners()
  setBodyDragCursor(false)
  dragState.pending = false
  dragState.active = false
  dragState.pointerId = null
  dragState.sourceId = ''
  dragState.sourceFeature = null
  dragState.initialOrderIds = []
  dragPreviewIds.value = []
}

function cancelDrag() {
  if (!dragState.pending && !dragState.active) return
  resetDragState()
}

function markClickSuppressed() {
  suppressNextClick = true
  if (suppressClickTimer) clearTimeout(suppressClickTimer)
  suppressClickTimer = setTimeout(() => {
    suppressNextClick = false
    suppressClickTimer = null
  }, 260)
}

function onEnabledCardPointerDown(feature, event) {
  if (!canReorder.value) return
  if (event.pointerType === 'mouse' && event.button !== 0) return
  if (event.target?.closest?.('.feature-toggle, button')) return

  const cardEl = event.currentTarget
  if (!(cardEl instanceof HTMLElement)) return
  const rect = cardEl.getBoundingClientRect()

  resetDragState()
  dragState.pending = true
  dragState.pointerId = event.pointerId
  dragState.sourceId = feature.id
  dragState.sourceFeature = feature
  dragState.startX = event.clientX
  dragState.startY = event.clientY
  dragState.offsetX = event.clientX - rect.left
  dragState.offsetY = event.clientY - rect.top
  dragState.x = rect.left
  dragState.y = rect.top
  dragState.width = rect.width
  dragState.height = rect.height
  dragState.initialOrderIds = featureStore.enabledFeatures.map(item => item.id)
  lastPointerClientX = event.clientX
  lastPointerClientY = event.clientY

  attachDragListeners()
}

function onWindowPointerMove(event) {
  if (dragState.pointerId !== null && event.pointerId !== dragState.pointerId) return
  if (!dragState.pending && !dragState.active) return

  lastPointerClientX = event.clientX
  lastPointerClientY = event.clientY

  if (dragState.pending) {
    const distance = Math.hypot(event.clientX - dragState.startX, event.clientY - dragState.startY)
    if (distance < DRAG_ACTIVATION_DISTANCE_PX) return
    dragState.pending = false
    dragState.active = true
    dragPreviewIds.value = [...dragState.initialOrderIds]
    setBodyDragCursor(true)
    scheduleAutoScroll()
  }

  event.preventDefault()
  dragState.x = event.clientX - dragState.offsetX
  dragState.y = event.clientY - dragState.offsetY
  updateDragPreviewByPointer(event.clientX, event.clientY)
}

function onWindowPointerUp(event) {
  if (dragState.pointerId !== null && event.pointerId !== dragState.pointerId) return
  if (!dragState.pending && !dragState.active) return

  const wasActive = dragState.active
  const finalOrder = [...dragPreviewIds.value]
  const initialOrder = [...dragState.initialOrderIds]

  resetDragState()

  if (wasActive) {
    markClickSuppressed()
    const changed = finalOrder.length === initialOrder.length
      && finalOrder.some((id, index) => id !== initialOrder[index])
    if (changed && canReorder.value) {
      featureStore.reorderEnabledFeatures(finalOrder)
    }
  }
}

function onWindowPointerCancel() {
  if (dragState.active) markClickSuppressed()
  cancelDrag()
}

function onWindowKeyDown(event) {
  if (event.key !== 'Escape' || !dragState.active) return
  event.preventDefault()
  event.stopPropagation()
  markClickSuppressed()
  cancelDrag()
}

function onWindowBlur() {
  cancelDrag()
}

function handleEnabledCardClick(feature) {
  if (suppressNextClick) {
    suppressNextClick = false
    if (suppressClickTimer) {
      clearTimeout(suppressClickTimer)
      suppressClickTimer = null
    }
    return
  }
  openFeature(feature)
}

function openFeature(feature) {
  if (!featureStore.isEnabled(feature.id) || !feature.navigation || !feature.route) return
  emit('update:modelValue', false)
  void router.push(feature.route)
}

async function removeFeature(feature) {
  if (pendingId.value) return
  cancelDrag()
  pendingId.value = feature.id
  try {
    if (await isFeatureRuntimeBusy(feature.id)) {
      try {
        await ElMessageBox.confirm(`${feature.label}正在运行。取消添加会立即安全停止相关任务，是否继续？`, `停止并取消添加${feature.label}`, { type: 'warning', confirmButtonText: '停止并取消添加', cancelButtonText: '取消' })
      } catch { return }
    }
    const result = await disableFeatureModule(feature.id, { store: featureStore, router })
    if (!result.success) ElMessage.error(`${feature.label}停用失败：${result.error}`)
  } finally { pendingId.value = '' }
}

async function addFeature(feature) {
  if (pendingId.value || !featureStore.isSupported(feature.id)) return
  cancelDrag()
  pendingId.value = feature.id
  try {
    const result = await enableFeatureModule(feature.id, { store: featureStore, appendToEnd: true })
    if (!result.success) return ElMessage.error(`${feature.label}添加失败：${result.warnings.join('；')}`)
    if (result.warnings.length) ElMessage.warning(`${feature.label}已添加；${result.warnings.join('；')}`)
  } finally { pendingId.value = '' }
}

async function restoreDefaultSidebar() {
  if (restoringDefault.value || pendingId.value) return
  cancelDrag()
  const targetDisabled = computeDefaultDisabledFeatureIds(featureStore.catalog, {
    isSupported: id => featureStore.isSupported(id)
  })
  const busyFeatures = []
  for (const id of targetDisabled) {
    if (featureStore.isEnabled(id) && await isFeatureRuntimeBusy(id)) {
      const feature = featureStore.catalog.find(item => item.id === id)
      if (feature) busyFeatures.push(feature.label)
    }
  }
  try {
    const message = busyFeatures.length
      ? `将恢复默认侧边栏布局与顺序（仅收纳「过期赛季」），并安全停止正在运行的：${busyFeatures.join('、')}。是否继续？`
      : '将侧边栏恢复为默认布局与顺序（展示全部常规功能，仅将「过期赛季」收纳在「更多」），是否继续？'
    await ElMessageBox.confirm(message, '恢复默认侧边栏', {
      type: busyFeatures.length ? 'warning' : 'info',
      confirmButtonText: '恢复默认',
      cancelButtonText: '取消'
    })
  } catch {
    return
  }

  restoringDefault.value = true
  try {
    const result = await applyDefaultFeatureLayout({ featureStore, router })
    if (result.warnings.length) {
      ElMessage.warning(result.warnings.join('；'))
    } else {
      ElMessage.success('已恢复默认侧边栏布局与顺序')
    }
  } finally {
    restoringDefault.value = false
  }
}

onUnmounted(() => {
  cancelDrag()
  if (suppressClickTimer) {
    clearTimeout(suppressClickTimer)
    suppressClickTimer = null
  }
  enabledCardEls.clear()
})
</script>

<style scoped lang="less">
.more-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 16px;
}

.more-search-input {
  flex: 1 1 auto;
}

.feature-section + .feature-section { margin-top: 20px; }
.section-header {
  display: flex;
  align-items: baseline;
  justify-content: flex-start;
  gap: 8px;
  margin: 0 0 10px;
}
.feature-section h3 { margin: 0; color: var(--text-secondary); font-size: 13px; font-weight: 500; }
.section-hint {
  color: var(--text-secondary);
  font-size: 11px;
  opacity: 0.72;
}
.feature-grid {
  position: relative;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: 10px;
}
.feature-card {
  position: relative;
  display: flex;
  min-height: 104px;
  padding: 12px 10px 10px;
  box-sizing: border-box;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid var(--border-base);
  border-radius: 10px;
  color: var(--text-primary);
  background: var(--surface-2, var(--bg-secondary));
  text-align: center;
  cursor: default;
  transition: border-color .15s ease, background-color .15s ease, transform .15s ease, opacity .15s ease;
}
.feature-card.is-enabled.is-navigation { cursor: pointer; }
.feature-card.is-enabled.is-reorderable {
  user-select: none;
  touch-action: none;
}
.feature-card.is-enabled.is-reorderable:not(.is-navigation) { cursor: grab; }
.feature-card.is-enabled.is-navigation:hover { background: var(--surface-hover); transform: translateY(-1px); }
.feature-grid.is-dragging-grid .feature-card:hover { transform: none; }
.feature-card.is-drag-source {
  border: 1.5px dashed var(--brand-color);
  background: color-mix(in srgb, var(--brand-color) 9%, var(--surface-2, var(--bg-secondary)));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--brand-color) 18%, transparent);
}
.feature-card.is-drag-source .feature-icon,
.feature-card.is-drag-source .feature-name,
.feature-card.is-drag-source .feature-tagline {
  opacity: 0.28;
}
.feature-card.is-drag-source .feature-toggle,
.feature-card.is-drag-source .feature-drag-handle {
  opacity: 0 !important;
  pointer-events: none;
}
.feature-card:focus-visible { outline: 2px solid var(--brand-color); outline-offset: 2px; }
.feature-card.is-disabled { color: var(--text-secondary); }
.feature-card.is-unsupported { color: var(--text-secondary); opacity: .5; cursor: not-allowed; }
.feature-icon { font-size: 24px; }
.feature-name { font-size: 13px; font-weight: 500; color: inherit; }
.feature-tagline {
  font-size: 11px;
  line-height: 1.35;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.feature-drag-handle {
  position: absolute;
  top: 8px;
  left: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  color: var(--text-secondary);
  opacity: 0;
  transition: opacity .15s ease, color .15s ease;
  cursor: grab;
}
.feature-card.is-reorderable:hover .feature-drag-handle,
.feature-card.is-reorderable:focus-within .feature-drag-handle {
  opacity: 0.65;
}
.feature-card.is-reorderable .feature-drag-handle:hover {
  opacity: 1;
  color: var(--text-primary);
}
.feature-toggle { position: absolute; top: 5px; right: 5px; opacity: 0; transform: scale(.82); transition: opacity .15s ease, transform .15s ease; }
.feature-card:hover .feature-toggle, .feature-card:focus-within .feature-toggle { opacity: 1; transform: scale(1); }
@media (hover: none) {
  .feature-toggle { opacity: 1; transform: scale(1); }
  .feature-card.is-reorderable .feature-drag-handle { opacity: 0.6; }
}
.feature-card-move-move {
  transition: transform 180ms cubic-bezier(0.2, 0, 0, 1);
}
.feature-card.is-drag-source.feature-card-move-move {
  transition: none;
}
:deep(.el-empty) { padding: 8px 0 4px; }
</style>

<style lang="less">
.more-features-dialog .el-dialog__body { max-height: min(68vh, 680px); overflow-y: auto; padding-top: 8px; }
body.is-dragging-feature-card,
body.is-dragging-feature-card * {
  cursor: grabbing !important;
  user-select: none !important;
}
.feature-card-drag-ghost {
  position: fixed;
  z-index: 4000;
  pointer-events: none;
  display: flex;
  box-sizing: border-box;
  padding: 12px 10px 10px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid var(--brand-color);
  border-radius: 10px;
  color: var(--text-primary);
  background: var(--surface-1, var(--bg-primary));
  text-align: center;
  box-shadow: 0 14px 30px rgba(0, 0, 0, 0.28), 0 0 0 1px color-mix(in srgb, var(--brand-color) 32%, transparent);
  transform: scale(1.03);
  will-change: left, top;

  .feature-icon { font-size: 24px; color: var(--brand-color); }
  .feature-name { font-size: 13px; font-weight: 500; color: inherit; }
  .feature-tagline {
    font-size: 11px;
    line-height: 1.35;
    color: var(--text-secondary);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
}
</style>
