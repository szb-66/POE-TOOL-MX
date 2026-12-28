<template>
  <div
    ref="controlShell"
    class="control-shell"
    :class="{ 'junfeng-only': state.rewardDetected }"
    :data-hydrated="hydrated ? 'true' : 'false'"
    @pointerenter="onShellPointerEnter"
    @pointerleave="onShellPointerLeave"
  >
    <div
      class="drag-handle"
      :class="{ 'is-visible': isInteractive }"
      title="拖动商店配方按钮组"
      @pointerdown="drag.pointerDown"
      @pointermove="drag.pointerMove"
      @pointerup="drag.pointerUp"
      @pointercancel="drag.pointerUp"
      @lostpointercapture="drag.pointerUp"
    >
      <span></span><span></span><span></span>
    </div>
    <div class="control-stack">
      <div class="button-row">
        <button
          v-if="state.recipeEnabled"
          v-show="!state.rewardDetected"
          class="poe-overlay-btn primary"
          :class="{ danger: state.automation?.status === 'running' }"
          :disabled="!state.canRun || busy !== ''"
          :title="state.actionReason || state.message || state.actionLabel"
          @pointerdown.stop.prevent="runFromPointer('action', $event)"
        >
          <img
            v-if="state.automation?.status !== 'running' && activeRecipeIcon"
            class="orb-mini"
            :src="activeRecipeIcon"
            alt=""
            aria-hidden="true"
          />
          <span>{{ busy === 'action' ? '处理中…' : state.actionLabel }}</span>
        </button>
        <button
          v-if="state.stashPickupEnabled"
          v-show="!state.rewardDetected"
          class="poe-overlay-btn primary stash-pickup-btn"
          :class="{ 'is-running': isStashPickupRunning || busy === 'stash' }"
          :disabled="isStashPickupRunning || !state.canStashPickup || busy !== ''"
          :title="stashPickupTitle"
          :aria-label="stashPickupTitle"
          @pointerdown.stop.prevent="runFromPointer('stash', $event)"
        >
          <span v-if="isStashPickupRunning || busy === 'stash'" class="run-dot" aria-hidden="true"></span>
          <span>{{ stashPickupButtonText }}</span>
        </button>
        <button
          v-if="state.junfengEnabled && state.rewardDetected"
          class="poe-overlay-btn primary"
          :class="{ 'is-running': state.junfengRunning || busy === 'junfeng' }"
          :disabled="state.junfengRunning || !state.canJunfeng || Boolean(busy)"
          :title="state.junfengReason || junfengButtonText"
          :aria-label="state.junfengReason || junfengButtonText"
          @pointerdown.stop.prevent="runFromPointer('junfeng', $event)"
        >
          <span v-if="state.junfengRunning || busy === 'junfeng'" class="run-dot" aria-hidden="true"></span>
          <span>{{ junfengButtonText }}</span>
        </button>
      </div>
      <div v-if="!state.rewardDetected && state.recipeEnabled" class="utility-row" :class="{ 'is-menu-open': recipeMenuOpen }">
        <div class="utility-buttons">
          <button
            class="poe-overlay-btn poe-overlay-btn--compact poe-overlay-btn--subtle"
            :disabled="!state.canRefresh || busy !== ''"
            :title="state.refreshReason || '重新读取已选择的仓库页'"
            @pointerdown.stop.prevent="runFromPointer('refresh', $event)"
          >{{ busy === 'refresh' ? '刷新中…' : state.refreshLabel }}</button>
          <button
            class="poe-overlay-btn poe-overlay-btn--compact poe-overlay-btn--subtle"
            :class="{ active: state.previewActive }"
            :disabled="!state.canPreview || busy !== ''"
            :title="state.previewReason || '在当前仓库页预览目标物品'"
            @pointerdown.stop.prevent="runFromPointer('preview', $event)"
          >{{ state.previewLabel }}</button>
          <div class="recipe-picker">
            <button
              class="poe-overlay-btn poe-overlay-btn--compact poe-overlay-btn--subtle"
              :class="{ active: recipeMenuOpen }"
              :disabled="!state.canSelectRecipe || busy !== ''"
              :title="state.recipeSelectionReason || '选择要取出的商城配方'"
              aria-label="取件配方"
              @pointerdown.stop.prevent="toggleRecipeMenu"
            >{{ activeRecipeOption?.label || '选择配方' }} ▾</button>
            <div v-if="recipeMenuOpen" ref="recipeMenu" class="recipe-menu">
              <button
                v-for="option in state.recipeOptions"
                :key="option.value"
                class="poe-overlay-btn poe-overlay-btn--compact"
                :class="{ active: option.value === state.activeRecipeId }"
                :disabled="busy !== ''"
                @pointerdown.stop.prevent="selectControlRecipe(option.value, $event)"
              >
                <img
                  v-if="recipeOrbIcon(option.value)"
                  class="orb-mini"
                  :src="recipeOrbIcon(option.value)"
                  alt=""
                  aria-hidden="true"
                />
                <span>{{ option.label }}</span>
              </button>
            </div>
          </div>
        </div>
        <div class="status-message" :class="{ ready: state.canRun }">
          {{ state.statusMessage || '正在同步商店配方状态…' }}
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { electronApi } from '@/api/electron'
import { useOverlayFontScale } from '@/composables/useOverlayFontScale'
import { collectVisibleInteractiveRects, serializeInteractiveRects } from '@/utils/overlayInteractiveRects'
import { createOverlayDrag } from '@/utils/useOverlayDrag'
import chaosOrbIcon from '@/assets/images/crafting-currency/chaos.png'
import regalOrbIcon from '@/assets/images/crafting-currency/regal.png'
import exaltedOrbIcon from '@/assets/images/crafting-currency/exalted.png'
import chromaticOrbIcon from '@/assets/images/crafting-currency/chromic.png'
import jewellerOrbIcon from '@/assets/images/crafting-currency/jewellers.png'
import fusingOrbIcon from '@/assets/images/crafting-currency/fusing.png'

const RECIPE_ORB_ICONS = Object.freeze({
  chaos: chaosOrbIcon,
  regal: regalOrbIcon,
  exalted: exaltedOrbIcon,
  chromatic: chromaticOrbIcon,
  jeweller: jewellerOrbIcon,
  fusing: fusingOrbIcon
})

function recipeOrbIcon(recipeId) {
  return RECIPE_ORB_ICONS[recipeId] || ''
}

const state = reactive({
  visible: false,
  canRefresh: false,
  canPreview: false,
  canRun: false,
  refreshLabel: '刷新仓库',
  previewLabel: '预览高亮',
  previewActive: false,
  actionLabel: '取出配方',
  activeRecipeId: 'chaos',
  recipeOptions: [],
  canSelectRecipe: false,
  recipeSelectionReason: '',
  statusMessage: '正在同步商店配方状态…',
  automation: { status: 'idle' },
  recipeEnabled: false,
  stashPickupEnabled: false,
  stashPickupRunning: false,
  canStashPickup: false,
  stashPickupLabel: '取出物品',
  stashPickupAutomation: { status: 'idle' },
  rewardDetected: false,
  junfengEnabled: false,
  junfengReady: false,
  junfengRunning: false,
  canJunfeng: false,
  junfengButtonLabel: '取出高亮',
  junfengAutomation: { status: 'idle' }
})
const busy = ref('')
const hydrated = ref(false)
const recipeMenuOpen = ref(false)
const activeRecipeOption = computed(() =>
  state.recipeOptions.find((option) => option.value === state.activeRecipeId)
)
const activeRecipeIcon = computed(() => recipeOrbIcon(state.activeRecipeId))
const isStashPickupRunning = computed(() => Boolean(
  state.stashPickupRunning || state.stashPickupAutomation?.status === 'running'
))
const stashPickupButtonText = computed(() => (
  isStashPickupRunning.value || busy.value === 'stash'
    ? '取出中'
    : (state.stashPickupLabel || '取出物品')
))
const stashPickupTitle = computed(() => (
  isStashPickupRunning.value
    ? '取出中'
    : (state.stashPickupReason || state.stashPickupLabel || '取出物品')
))
const junfengButtonText = computed(() => busy.value === 'junfeng'
  ? '进行中（0/0）'
  : state.junfengButtonLabel
)
const controlShell = ref(null)
const recipeMenu = ref(null)
const hovered = ref(false)
const dragging = ref(false)
const isInteractive = computed(() => hovered.value || dragging.value)
let disposeState
let disposeHover
let resizeObserver
let lastRectsKey = ''
let lastReportedWidth = 0
let lastReportedHeight = 0
let pendingIncomingResponse = null
let unmounted = false
let pendingActionFailure = ''
let pendingJunfengFailure = ''
let pendingSelectionFailure = ''
const drag = createOverlayDrag((message) => electronApi.chaosRecipe.moveControl(message), {
  finalCoordinates: true,
  onDraggingChange: (active) => {
    dragging.value = active
  }
})

function onShellPointerEnter() {
  hovered.value = true
}

function onShellPointerLeave() {
  if (!dragging.value) hovered.value = false
}

const fontScale = useOverlayFontScale(null, {
  onChange: () => {
    if (!hydrated.value) return
    void nextTick(reportContentSize)
  }
})

function applyState(response) {
  const snapshot = response?.success ? response.data : response
  if (!snapshot) return
  if (snapshot.visible === false && hydrated.value) {
    // 窗口隐藏期间保留上一次可见时的按钮启用样式与布局尺寸，避免隐藏前把「取出物品」等按钮刷成灰暗禁用态导致下次重显首帧闪变；
    // 仅同步模块开关与自动化运行结束状态，防止下次重显残留旧的「停止」文案；仅在布局可见按钮结构变化时才重测隐藏窗尺寸；同时复位抓手悬停/拖拽态。
    const layoutChanged = (
      state.recipeEnabled !== Boolean(snapshot.recipeEnabled) ||
      state.stashPickupEnabled !== Boolean(snapshot.stashPickupEnabled) ||
      state.junfengEnabled !== Boolean(snapshot.junfengEnabled)
    )
    state.visible = false
    hovered.value = false
    dragging.value = false
    state.recipeEnabled = Boolean(snapshot.recipeEnabled)
    state.stashPickupEnabled = Boolean(snapshot.stashPickupEnabled)
    state.junfengEnabled = Boolean(snapshot.junfengEnabled)
    if (snapshot.automation) state.automation = snapshot.automation
    if (snapshot.stashPickupAutomation) state.stashPickupAutomation = snapshot.stashPickupAutomation
    if (snapshot.junfengAutomation) state.junfengAutomation = snapshot.junfengAutomation
    state.stashPickupRunning = Boolean(snapshot.stashPickupRunning)
    state.junfengRunning = Boolean(snapshot.junfengRunning)
    if (snapshot.stashPickupAutomation?.status !== 'running' && snapshot.stashPickupLabel) {
      state.stashPickupLabel = snapshot.stashPickupLabel
    }
    if (!snapshot.junfengRunning && snapshot.junfengButtonLabel) {
      state.junfengButtonLabel = snapshot.junfengButtonLabel
    }
    recipeMenuOpen.value = false
    if (layoutChanged) void nextTick(reportContentSize)
    return
  }
  Object.assign(state, snapshot)
  if (!state.visible) {
    hovered.value = false
    dragging.value = false
  }
  if (pendingActionFailure) {
    state.actionReason = pendingActionFailure
    pendingActionFailure = ''
  }
  if (pendingJunfengFailure) {
    state.junfengReason = pendingJunfengFailure
    pendingJunfengFailure = ''
  }
  if (pendingSelectionFailure) {
    state.recipeSelectionReason = pendingSelectionFailure
    pendingSelectionFailure = ''
  }
  if (!state.canSelectRecipe) recipeMenuOpen.value = false
  if (hydrated.value) void nextTick(reportContentSize)
}

function syncInteractiveRects({ force = false } = {}) {
  if (!force && !hydrated.value) return
  const root = controlShell.value
  if (!root) return
  const rects = collectVisibleInteractiveRects(root, '.drag-handle, button', 2)
  const key = serializeInteractiveRects(rects)
  if (key === lastRectsKey) return
  lastRectsKey = key
  electronApi.chaosRecipe.syncControlInteractiveRects?.(rects)
}

function reportContentSize(options = {}) {
  const force = Boolean(options?.force)
  if (!force && !hydrated.value) return
  const bounds = controlShell.value?.getBoundingClientRect()
  if (!bounds?.width || !bounds?.height) return
  const menuBounds = recipeMenuOpen.value ? recipeMenu.value?.getBoundingClientRect?.() : null
  const width = Math.ceil(Math.max(bounds.width, bounds.right, menuBounds ? menuBounds.right + 4 : 0))
  const height = Math.ceil(Math.max(bounds.height, bounds.bottom, menuBounds ? menuBounds.bottom + 4 : 0))
  if (width !== lastReportedWidth || height !== lastReportedHeight) {
    lastReportedWidth = width
    lastReportedHeight = height
    electronApi.chaosRecipe.resizeControl({ width, height })
  }
  syncInteractiveRects({ force })
}

watch(recipeMenu, (el, prev) => {
  if (prev) resizeObserver?.unobserve(prev)
  if (el) resizeObserver?.observe(el)
  if (hydrated.value) void nextTick(reportContentSize)
})

watch(recipeMenuOpen, () => {
  if (hydrated.value) void nextTick(reportContentSize)
})

async function run(kind) {
  if (busy.value || (kind === 'junfeng' && state.junfengRunning) || (kind === 'stash' && isStashPickupRunning.value)) return
  busy.value = kind
  try {
    const response = kind === 'junfeng'
      ? await electronApi.junfeng.start()
      : kind === 'stash'
      ? await electronApi.stashPickup.start()
      : kind === 'refresh'
      ? await electronApi.chaosRecipe.controlRefresh()
      : kind === 'preview'
        ? await electronApi.chaosRecipe.controlPreview()
        : await electronApi.chaosRecipe.controlAction()
    if (!response?.success) {
      const failure = response?.error?.message || '操作失败'
      if (kind === 'junfeng') pendingJunfengFailure = failure
      else pendingActionFailure = failure
    }
  } finally {
    try {
      applyState(await electronApi.chaosRecipe.getControlState())
    } finally {
      busy.value = ''
    }
  }
}

function runFromPointer(kind, event) {
  if (event.button === 0) void run(kind)
}

function toggleRecipeMenu(event) {
  if (event.button === 0 && state.canSelectRecipe && !busy.value) {
    recipeMenuOpen.value = !recipeMenuOpen.value
  }
}

async function selectControlRecipe(recipeId, event) {
  if (event.button !== 0 || busy.value) return
  recipeMenuOpen.value = false
  busy.value = 'recipe'
  try {
    const response = await electronApi.chaosRecipe.selectControlRecipe(recipeId)
    if (!response?.success) pendingSelectionFailure = response?.error?.message || '切换配方失败'
    else applyState(response)
  } finally {
    busy.value = ''
    applyState(await electronApi.chaosRecipe.getControlState())
  }
}

onMounted(async () => {
  unmounted = false
  disposeState = electronApi.chaosRecipe.onControlState((response) => {
    if (!hydrated.value) {
      pendingIncomingResponse = response
      return
    }
    applyState(response)
  })
  disposeHover = electronApi.chaosRecipe.onControlHover?.((active) => {
    hovered.value = Boolean(active)
  })
  const [initialResponse] = await Promise.all([
    Promise.resolve(electronApi.chaosRecipe.getControlState()).catch(() => null),
    fontScale.ready
  ])
  if (unmounted) return
  applyState(pendingIncomingResponse || initialResponse)
  pendingIncomingResponse = null
  await nextTick()
  if (unmounted) return
  reportContentSize({ force: true })
  hydrated.value = true
  resizeObserver = new ResizeObserver(reportContentSize)
  if (controlShell.value) resizeObserver.observe(controlShell.value)
  if (recipeMenu.value) resizeObserver.observe(recipeMenu.value)
})
onUnmounted(() => {
  unmounted = true
  drag.dispose()
  resizeObserver?.disconnect()
  disposeState?.()
  disposeHover?.()
})
</script>

<style scoped>
:global(html), :global(body), :global(#app), :global(.app-root) {
  width: max-content;
  height: max-content;
  margin: 0;
  overflow: hidden;
  background: transparent !important;
}
.control-shell {
  box-sizing: border-box;
  flex: none;
  display: grid;
  grid-template-columns: 22px max-content;
  grid-template-rows: auto;
  align-items: center;
  column-gap: var(--overlay-space-1);
  width: max-content;
  height: max-content;
  padding: var(--overlay-space-1);
  border: 0;
  background: transparent;
  box-shadow: none;
  font-family: var(--font-ui);
  user-select: none;
}
.control-shell[data-hydrated='false'] {
  opacity: 0;
}
.control-shell.junfeng-only {
  grid-template-rows: minmax(var(--overlay-control-height-large), auto);
  padding: var(--overlay-space-1);
  border: 0;
  background: transparent;
  box-shadow: none;
}
.control-shell.junfeng-only .drag-handle { grid-row: 1; }
.control-stack {
  display: flex;
  flex-direction: column;
  gap: var(--overlay-space-1);
  min-width: 0;
}
.button-row {
  display: flex;
  align-items: center;
  gap: var(--overlay-space-2);
}
.utility-row {
  display: flex;
  align-items: center;
  gap: var(--overlay-space-1);
}
.utility-buttons {
  display: flex;
  align-items: center;
  gap: var(--overlay-space-1);
}
.drag-handle {
  grid-row: 1;
  align-self: stretch;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  cursor: grab;
  touch-action: none;
  opacity: 0;
  transition: opacity 0.14s ease;
}
.drag-handle.is-visible {
  opacity: 1;
}
.drag-handle:active { cursor: grabbing; }
.drag-handle span {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: #e2b872;
  box-shadow: 0 1px 3px rgba(0, 0, 0, .95), 0 0 0 1px rgba(0, 0, 0, .65);
}
.button-row button {
  --poe-btn-font-size: calc(var(--overlay-font-size, 12px) * 1.08);
  --poe-btn-height: max(36px, calc(var(--overlay-font-size, 12px) * 2.85));
  --poe-btn-cap-width: calc(var(--poe-btn-height) * 0.25);
  --poe-btn-padding-x: calc(var(--poe-btn-cap-width) + 0.9em);
  flex: 1 0 auto;
  min-width: 112px;
  height: var(--poe-btn-height);
  min-height: var(--poe-btn-height);
}
.button-row button.stash-pickup-btn {
  min-width: max(112px, calc(var(--poe-btn-padding-x) * 2 + var(--poe-btn-font-size) * 4.2));
}
.utility-row.is-menu-open .utility-buttons > button,
.utility-row.is-menu-open .recipe-picker > button,
.utility-row.is-menu-open .status-message {
  visibility: hidden;
}
.utility-buttons button {
  --poe-btn-font-size: var(--overlay-font-size-small, 11px);
  --poe-btn-height: max(24px, calc(var(--overlay-font-size-small, 11px) * 2.2));
  --poe-btn-cap-width: calc(var(--poe-btn-height) * 0.25);
  --poe-btn-padding-x: calc(var(--poe-btn-cap-width) + 0.55em);
  flex: 0 0 auto;
  height: var(--poe-btn-height);
  min-height: var(--poe-btn-height);
}
.recipe-picker {
  display: block;
}
.recipe-menu {
  position: fixed;
  z-index: 10;
  top: calc(var(--overlay-space-1) + max(36px, calc(var(--overlay-font-size, 12px) * 2.85)) + var(--overlay-space-1));
  left: calc(var(--overlay-space-1) + 22px + var(--overlay-space-1));
  width: max-content;
  display: grid;
  grid-template-columns: repeat(7, max-content);
  gap: 4px;
  padding: 4px;
  border: 1px solid #6b4e2c;
  background: rgba(8, 8, 9, 0.94);
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.82), inset 0 0 0 1px rgba(255, 220, 132, 0.08);
}
.orb-mini {
  flex: none;
  width: calc(var(--poe-btn-font-size, 12px) * 1.15);
  height: calc(var(--poe-btn-font-size, 12px) * 1.15);
  object-fit: contain;
  display: block;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.85));
}
.run-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #72d99a;
  box-shadow: 0 0 6px rgba(114, 217, 154, 0.8);
  animation: stash-dot-pulse 1.4s ease-in-out infinite;
}
.recipe-menu button {
  --poe-btn-font-size: var(--overlay-font-size-small, 11px);
  --poe-btn-height: max(24px, calc(var(--overlay-font-size-small, 11px) * 2.2));
  --poe-btn-cap-width: calc(var(--poe-btn-height) * 0.25);
  --poe-btn-padding-x: calc(var(--poe-btn-cap-width) + 0.52em);
  min-width: max-content;
  height: var(--poe-btn-height);
  padding: 0 var(--poe-btn-padding-x);
  font-size: var(--poe-btn-font-size);
}
button.primary:not(:disabled):not(.danger):not(:hover):not(:active) {
  color: #f3cc90;
}
button.primary.is-running,
button.primary.is-running:disabled {
  border-image-source: url('../../assets/images/overlay-buttons/poe-btn-wide-hover.png');
  color: #fff1cc;
  filter: drop-shadow(0 0 4px rgba(236, 174, 78, 0.45));
  cursor: default;
  animation: stash-running-breathe 1.8s ease-in-out infinite;
}
button:not(:disabled):hover {
  cursor: pointer;
}
button:not(:disabled):active {
  cursor: pointer;
}
button:disabled {
  cursor: not-allowed;
}
.status-message {
  min-width: 0;
  max-width: calc(220px * var(--overlay-font-scale, 1));
  overflow: hidden;
  padding: 3px 10px;
  border: 1px solid rgba(132, 96, 55, 0.56);
  border-radius: 0;
  background:
    linear-gradient(90deg, rgba(18, 14, 10, 0.86) 0%, rgba(10, 10, 11, 0.9) 100%),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.65);
  color: #eac78b;
  font-size: var(--overlay-font-size-small);
  line-height: 1.45;
  text-shadow: 0 1px 2px rgba(0, 0, 0, .95);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.status-message.ready {
  border-color: rgba(114, 188, 130, 0.48);
  color: #a7dca6;
}
@keyframes stash-dot-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: .4; transform: scale(.8); }
}
@keyframes stash-running-breathe {
  0%, 100% { filter: drop-shadow(0 0 5px rgba(236, 174, 78, 0.55)); }
  50% { filter: drop-shadow(0 0 2px rgba(236, 174, 78, 0.2)); }
}
</style>
