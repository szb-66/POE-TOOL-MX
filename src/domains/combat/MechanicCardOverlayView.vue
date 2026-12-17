<template>
  <div
    class="card-button-stage"
    :class="{ 'is-preview-demo': isPreviewMode }"
    @pointerdown.stop.prevent
    @pointerup.stop.prevent
    @click.stop.prevent
  >
    <div v-if="isPreviewMode" class="preview-mock-card" aria-hidden="true">
      <div class="preview-mock-header">原始根须</div>
      <div class="preview-mock-body">
        <div class="preview-mock-line">神圣动物生成率提高 72%</div>
        <div class="preview-mock-line">神圣动物怪物群规模提高 28%</div>
      </div>
      <div class="preview-mock-tray">
        <span class="preview-orb orb-alch" />
        <span class="preview-orb orb-scour" />
        <span class="preview-orb orb-chaos" />
        <span class="preview-orb orb-vaal" />
      </div>
    </div>

    <button
      v-if="buttonVisible"
      type="button"
      class="mechanic-pill-btn"
      :class="{
        'is-running': isRunning,
        'is-busy': clicking,
        'is-error': Boolean(inlineError)
      }"
      :aria-label="buttonAriaLabel"
      :title="buttonTooltip"
      @pointerdown.stop.prevent="handlePointerDown"
      @pointerup.stop.prevent="handlePointerUp"
      @click.stop.prevent="handleClick"
    >
      <span class="btn-icon" aria-hidden="true">
        <svg v-if="isRunning" viewBox="0 0 16 16" fill="none">
          <rect
            x="3.2"
            y="3.2"
            width="9.6"
            height="9.6"
            rx="1.8"
            stroke="currentColor"
            stroke-width="1.75"
            fill="currentColor"
            fill-opacity="0.22"
          />
        </svg>
        <svg v-else viewBox="0 0 16 16" fill="none">
          <path
            d="M9.1 1.8L3.4 9.1h4.1l-.7 5.1 5.8-7.3H8.5l.6-5.1Z"
            stroke="currentColor"
            stroke-width="1.55"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </span>
      <span class="btn-label">{{ buttonLabel }}</span>
    </button>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { electronApi } from '@/api/electron'

const route = useRoute()

const slotIndex = computed(() => {
  const raw = Number(route.query?.slot)
  return Number.isInteger(raw) && raw >= 0 ? raw : 0
})

const previewMode = computed(() => String(route.query?.preview || '').trim().toLowerCase())
const isPreviewMode = computed(() => previewMode.value === 'idle' || previewMode.value === 'running')

const overlayState = ref({
  slotIndex: 0,
  visible: false,
  mode: 'idle',
  operations: 0
})
const clicking = ref(false)
const inlineError = ref('')
let disposeStateListener = null
let clearErrorTimer = null
let lastPointerDownAt = 0
let lastTriggerAt = 0
let lastGuardRevision = 0
let localClickGuardUntil = 0

const isRunning = computed(() => overlayState.value.mode === 'running')
const buttonVisible = computed(() => isPreviewMode.value || Boolean(overlayState.value.visible))

const buttonLabel = computed(() => {
  if (inlineError.value && !isRunning.value) return '无法启动'
  if (!isRunning.value) return '自动洗词'
  const ops = Math.max(0, Math.round(Number(overlayState.value.operations || 0)))
  return ops > 0 ? `停止 · ${ops}次` : '停止洗词'
})

const buttonTooltip = computed(() => {
  if (inlineError.value && !isRunning.value) return inlineError.value
  return isRunning.value ? '点击立即停止自动洗词' : '点击锁定此卡片开始自动洗词'
})

const buttonAriaLabel = computed(() => {
  if (inlineError.value && !isRunning.value) return inlineError.value
  return isRunning.value ? `停止洗词，当前已操作 ${overlayState.value.operations || 0} 次` : '自动洗词'
})

function applyPreviewIfNeeded() {
  if (!isPreviewMode.value) return
  const previewOps = Number(route.query?.ops)
  overlayState.value = {
    slotIndex: slotIndex.value,
    visible: true,
    mode: previewMode.value === 'running' ? 'running' : 'idle',
    operations: previewMode.value === 'running'
      ? (Number.isFinite(previewOps) && previewOps >= 0 ? Math.round(previewOps) : 8)
      : 0
  }
}

function clearInlineError() {
  if (clearErrorTimer !== null) {
    clearTimeout(clearErrorTimer)
    clearErrorTimer = null
  }
  inlineError.value = ''
}

function showInlineError(message) {
  const text = String(message || '').trim() || '启动自动洗词失败'
  clearInlineError()
  inlineError.value = text
  clearErrorTimer = setTimeout(() => {
    clearErrorTimer = null
    inlineError.value = ''
  }, 1800)
}

function extractResultError(result) {
  if (!result || result.success !== false || result.cancelled) return ''
  if (typeof result.error === 'string') return result.error.trim()
  if (result.error && typeof result.error === 'object') {
    return String(result.error.message || result.error.code || '').trim()
  }
  return '启动自动洗词失败'
}

function applyIncomingState(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return
  const nextGuardRev = Number(snapshot.guardRevision || 0)
  const guardMs = Math.max(0, Math.min(300, Number(snapshot.clickGuardMs || 0)))
  if (snapshot.mode === 'running') {
    localClickGuardUntil = 0
    clearInlineError()
  } else if (nextGuardRev > lastGuardRevision && guardMs > 0) {
    lastGuardRevision = nextGuardRev
    localClickGuardUntil = Date.now() + guardMs
  }
  overlayState.value = {
    ...overlayState.value,
    ...snapshot
  }
  clicking.value = false
}

async function triggerAction() {
  const now = Date.now()
  if (!isPreviewMode.value && !isRunning.value && now < localClickGuardUntil) return
  if (clicking.value || (now - lastTriggerAt) < 160) return
  lastTriggerAt = now
  if (isPreviewMode.value) {
    clearInlineError()
    overlayState.value = {
      ...overlayState.value,
      mode: isRunning.value ? 'idle' : 'running',
      operations: isRunning.value ? 0 : 8
    }
    return
  }
  clicking.value = true
  clearInlineError()
  try {
    const result = await electronApi.combat.clickMechanicCardOverlay({ slotIndex: slotIndex.value })
    const errMsg = extractResultError(result)
    if (errMsg) {
      showInlineError(errMsg)
    }
  } catch (error) {
    showInlineError(error?.message || String(error) || '点击自动洗词失败')
  } finally {
    setTimeout(() => {
      clicking.value = false
    }, 180)
  }
}

function handlePointerDown(event) {
  if (event.button === 0) {
    lastPointerDownAt = Date.now()
    void triggerAction()
  }
}

function handlePointerUp(event) {
  // 兜底：若驱动或系统异常丢失 pointerdown 而仅投递 pointerup，仍响应本次左键点击
  if (event.button === 0 && (Date.now() - lastPointerDownAt) > 350) {
    void triggerAction()
  }
}

function handleClick(event) {
  // 兜底：兼容键盘/辅助工具/合成点击，正常鼠标点击已由 pointerdown 触发并去重
  if (event.detail === 0 || (Date.now() - lastPointerDownAt) > 350) {
    void triggerAction()
  }
}

watch(() => [route.query?.preview, route.query?.ops, route.query?.slot], () => {
  applyPreviewIfNeeded()
}, { immediate: true })

onMounted(async () => {
  if (isPreviewMode.value) {
    applyPreviewIfNeeded()
    return
  }
  disposeStateListener = electronApi.combat.onMechanicCardOverlayState(applyIncomingState)
  const initial = await electronApi.combat.notifyMechanicCardOverlayReady({ slotIndex: slotIndex.value })
  if (initial) applyIncomingState(initial)
})

onUnmounted(() => {
  clearInlineError()
  disposeStateListener?.()
  disposeStateListener = null
})
</script>

<style scoped>
:global(html),
:global(body),
:global(#app) {
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  overflow: hidden;
  background: transparent !important;
}

.card-button-stage {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  padding: 2px;
  user-select: none;
  font-family: var(--font-ui, 'Microsoft YaHei UI', system-ui, sans-serif);
}

.card-button-stage.is-preview-demo {
  flex-direction: column;
  gap: 8px;
  min-height: 100vh;
  background: radial-gradient(circle at 50% 35%, #231f1a 0%, #100e0c 72%);
}

.preview-mock-card {
  width: 248px;
  border: 1px solid rgba(196, 158, 92, 0.55);
  border-radius: 3px;
  background: rgba(8, 8, 10, 0.94);
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.65);
  overflow: hidden;
}

.preview-mock-header {
  padding: 5px 10px;
  text-align: center;
  font-size: 13px;
  font-weight: 700;
  color: #ffff77;
  background: linear-gradient(180deg, rgba(114, 88, 38, 0.72), rgba(52, 40, 18, 0.92));
  border-bottom: 1px solid rgba(206, 168, 108, 0.45);
}

.preview-mock-body {
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  text-align: center;
}

.preview-mock-line {
  font-size: 12px;
  color: #8888ff;
}

.preview-mock-tray {
  display: flex;
  justify-content: center;
  gap: 8px;
  padding: 6px 10px 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(14, 13, 12, 0.96);
}

.preview-orb {
  width: 22px;
  height: 22px;
  border-radius: 4px;
  border: 1px solid rgba(194, 160, 100, 0.48);
  background: radial-gradient(circle at 38% 35%, #d6b67c, #4b3820);
}

.preview-orb.orb-scour {
  background: radial-gradient(circle at 38% 35%, #d4d7de, #4e535d);
}

.preview-orb.orb-chaos {
  background: radial-gradient(circle at 38% 35%, #e2b870, #694922);
}

.preview-orb.orb-vaal {
  background: radial-gradient(circle at 38% 35%, #e25f58, #5c1614);
}

.mechanic-pill-btn {
  -webkit-app-region: no-drag;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 140px;
  height: 38px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid rgba(208, 171, 107, 0.82);
  background: linear-gradient(180deg, rgba(38, 31, 22, 0.96) 0%, rgba(19, 16, 13, 0.98) 100%);
  color: #f4e2bc;
  box-shadow:
    0 3px 10px rgba(0, 0, 0, 0.64),
    inset 0 1px 0 rgba(255, 234, 190, 0.26),
    inset 0 -1px 0 rgba(0, 0, 0, 0.45);
  font-family: inherit;
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.25px;
  white-space: nowrap;
  cursor: pointer;
  outline: none;
  transition:
    border-color 0.14s ease,
    background 0.14s ease,
    box-shadow 0.14s ease,
    color 0.14s ease,
    transform 0.08s ease;
}

.mechanic-pill-btn:hover {
  border-color: #ecc984;
  background: linear-gradient(180deg, rgba(56, 44, 28, 0.97) 0%, rgba(28, 22, 16, 0.98) 100%);
  color: #fff3d6;
  box-shadow:
    0 3px 12px rgba(0, 0, 0, 0.68),
    0 0 8px rgba(214, 174, 102, 0.34),
    inset 0 1px 0 rgba(255, 240, 204, 0.32);
}

.mechanic-pill-btn:active {
  transform: translateY(0.5px);
}

.mechanic-pill-btn.is-running {
  border-color: rgba(235, 98, 82, 0.9);
  background: linear-gradient(180deg, rgba(72, 24, 21, 0.96) 0%, rgba(38, 13, 12, 0.98) 100%);
  color: #ffdcd6;
  box-shadow:
    0 3px 10px rgba(0, 0, 0, 0.65),
    0 0 8px rgba(232, 92, 74, 0.3),
    inset 0 1px 0 rgba(255, 196, 186, 0.22);
  animation: mechanic-pill-pulse 1.5s ease-in-out infinite;
}

.mechanic-pill-btn.is-running:hover {
  border-color: #ff8678;
  background: linear-gradient(180deg, rgba(94, 30, 26, 0.98) 0%, rgba(52, 16, 14, 0.99) 100%);
  color: #fff2ef;
}

.mechanic-pill-btn.is-busy {
  opacity: 0.84;
}

.mechanic-pill-btn.is-error {
  border-color: rgba(242, 138, 86, 0.92);
  background: linear-gradient(180deg, rgba(66, 36, 18, 0.97) 0%, rgba(36, 18, 10, 0.98) 100%);
  color: #ffe3c9;
}

.btn-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 15px;
  height: 15px;
  color: #e9c479;
}

.mechanic-pill-btn.is-running .btn-icon {
  width: 13px;
  height: 13px;
  color: #ff7e6d;
}

.btn-icon svg {
  width: 100%;
  height: 100%;
  display: block;
}

.btn-label {
  display: inline-block;
  font-variant-numeric: tabular-nums;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.72);
}

@keyframes mechanic-pill-pulse {
  0%, 100% {
    border-color: rgba(235, 98, 82, 0.92);
    box-shadow:
      0 3px 10px rgba(0, 0, 0, 0.65),
      0 0 8px rgba(232, 92, 74, 0.34),
      inset 0 1px 0 rgba(255, 196, 186, 0.22);
  }
  50% {
    border-color: rgba(235, 152, 92, 0.65);
    box-shadow:
      0 3px 10px rgba(0, 0, 0, 0.65),
      0 0 4px rgba(232, 92, 74, 0.16),
      inset 0 1px 0 rgba(255, 196, 186, 0.16);
  }
}
</style>
