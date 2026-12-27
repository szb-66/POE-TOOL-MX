<template>
  <div v-if="overlayState" class="mechanic-overlay-stage" :class="{ 'is-preview-demo': isAnyPreviewBackdrop }">
    <!-- 仅在 preview=matched_highlight 预览模式下渲染模拟 PoE 卡片底图，用于视觉验收框选贴合度 -->
    <div v-if="isHighlightPreviewDemo" class="preview-poe-backdrop" aria-hidden="true">
      <div class="preview-poe-card">
        <div class="preview-poe-header">鲜活根须</div>
        <div class="preview-poe-body">
          <div class="preview-poe-line is-guard">由神圣动物守卫</div>
          <div class="preview-poe-divider" />
          <div class="preview-poe-line">额外包含 5 个通货物品</div>
          <div class="preview-poe-line">神圣动物生成率提高 92%</div>
          <div class="preview-poe-line">物品数量提高 48%</div>
          <div class="preview-poe-line">额外包含 2 个命运卡</div>
          <div class="preview-poe-line">额外包含 1 件传奇物品</div>
        </div>
      </div>
    </div>

    <!-- 1. 顶部状态反馈横幅 -->
    <main
      ref="bannerElement"
      v-if="showBanner"
      :key="overlayState.id"
      class="mechanic-feedback-banner"
      :class="[`tone-${overlayState.tone || 'info'}`, { 'is-fading': isFading, 'is-positioned': hasCustomBannerRect }]"
      :style="bannerStyle"
      role="status"
      aria-live="polite"
    >
      <div class="accent-bar" aria-hidden="true" />
      <div class="icon-badge" aria-hidden="true">
        <svg v-if="overlayState.tone === 'starting'" class="spin-icon" viewBox="0 0 24 24" fill="none">
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-opacity="0.25" stroke-width="2.4" />
          <path d="M12 3.5a8.5 8.5 0 0 1 8.5 8.5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" />
        </svg>
        <svg v-else-if="overlayState.tone === 'matched'" viewBox="0 0 24 24" fill="none">
          <path d="M5 13l4.2 4.2L19 7.5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <svg v-else-if="overlayState.tone === 'alert' || overlayState.tone === 'warning'" viewBox="0 0 24 24" fill="none">
          <path d="M12 3.8L21 19.5H3L12 3.8Z" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round" />
          <path d="M12 9.4v4.6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
          <circle cx="12" cy="16.8" r="1.15" fill="currentColor" />
        </svg>
        <svg v-else-if="overlayState.tone === 'error'" viewBox="0 0 24 24" fill="none">
          <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2.1" />
          <path d="M9 9l6 6M15 9l-6 6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
        </svg>
        <svg v-else-if="overlayState.tone === 'started'" viewBox="0 0 24 24" fill="none">
          <path d="M13 2.8L4.8 13.4h6.4L10.6 21.2L19.2 10.6h-6.4L13 2.8Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
        </svg>
        <svg v-else viewBox="0 0 24 24" fill="none">
          <rect x="6.5" y="6.5" width="11" height="11" rx="2.2" stroke="currentColor" stroke-width="2.2" />
        </svg>
      </div>

      <div class="copy-col">
        <div class="title-row">
          <strong class="title-text">{{ overlayState.title }}</strong>
          <span v-if="overlayState.badge" class="status-pill">{{ overlayState.badge }}</span>
        </div>
        <p class="detail-text">{{ overlayState.detail }}</p>
      </div>

      <div class="countdown-track" aria-hidden="true">
        <span
          v-if="overlayState.tone === 'starting'"
          :key="`ind-${overlayState.id}`"
          class="countdown-indeterminate"
        />
        <span
          v-else
          :key="overlayState.id"
          class="countdown-fill"
          :style="{ animationDuration: `${Math.max(800, Number(overlayState.durationMs || 4000))}ms` }"
        />
      </div>
    </main>

    <!-- 2. 命中词缀屏幕原位框选高亮层（移鼠即消失） -->
    <div v-if="showHighlights" class="affix-highlight-layer" aria-hidden="true">
      <div
        v-for="(box, idx) in highlightBoxes"
        :key="`${overlayState.id}-hl-${box.id ?? idx}`"
        class="affix-highlight-box"
        :style="highlightBoxStyle(box)"
      >
        <span class="hl-corner hl-tl" />
        <span class="hl-corner hl-tr" />
        <span class="hl-corner hl-bl" />
        <span class="hl-corner hl-br" />
        <span v-if="box.badgeSide !== 'hidden'" class="hl-badge" :class="{ 'is-left': box.badgeSide === 'left' }">
          <svg viewBox="0 0 16 16" fill="none">
            <path d="M3.2 8.4l3 3.1L12.8 4.8" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>命中</span>
        </span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { electronApi } from '../../api/electron.js'

const route = useRoute()
const overlayState = ref(null)
const bannerElement = ref(null)
const isFading = ref(false)
const previewModeKey = ref('')
let removeListener = null
let fadeTimer = null

const PREVIEW_PRESETS = Object.freeze({
  starting: {
    id: 10,
    revision: 1,
    tone: 'starting',
    badge: '初始化中',
    title: '正在启动玩法洗词引擎，请稍候…（按 Alt+3 取消）',
    detail: '首次加载 OCR 识别模型约需 2~3 秒，启动后将自动全屏定位唯一玩法卡片，期间请勿移动鼠标',
    durationMs: 25000,
    bannerVisible: true,
    highlightsVisible: false,
    bannerRect: { x: 250, y: 26, width: 540, height: 82 },
    highlightBoxes: []
  },
  missing_currency: {
    id: 1,
    revision: 1,
    tone: 'alert',
    badge: '缺少通货',
    title: '玩法洗词已停止：缺少对应通货（混沌石）',
    detail: '本次已操作 1 次，请补充背包对应通货后重新启动',
    durationMs: 5000,
    bannerVisible: true,
    highlightsVisible: false,
    highlightBoxes: []
  },
  matched: {
    id: 2,
    revision: 1,
    tone: 'matched',
    badge: '已达标',
    title: '玩法洗词完成：已命中【高生成率单核】（共 14 次）',
    detail: '已洗出目标词条（命中组合「高生成率单核」：神圣动物生成率提高 92%）',
    durationMs: 4500,
    bannerVisible: true,
    highlightsVisible: false,
    highlightBoxes: []
  },
  matched_highlight: {
    id: 11,
    revision: 1,
    tone: 'matched',
    badge: '已达标',
    title: '玩法洗词完成：已命中【高生成率双核】（共 14 次）',
    detail: '已原位框选命中词缀，移动鼠标后高亮框自动消失',
    durationMs: 4500,
    bannerVisible: true,
    highlightsVisible: true,
    bannerRect: { x: 250, y: 26, width: 540, height: 82 },
    highlightBoxes: [
      { id: 1, x: 416, y: 330, width: 208, height: 31, text: '神圣动物生成率提高 92%', keyword: '神圣动物生成率提高' },
      { id: 2, x: 444, y: 367, width: 152, height: 31, text: '物品数量提高 48%', keyword: '物品数量提高' }
    ]
  },
  started: {
    id: 3,
    revision: 1,
    tone: 'started',
    badge: '已启动',
    title: '玩法洗词已启动（按 Alt+3 急停）',
    detail: '运行期间请勿移动鼠标，命中心仪词条后将自动停止',
    durationMs: 1600,
    bannerVisible: true,
    highlightsVisible: false,
    highlightBoxes: []
  }
})

const isHighlightPreviewDemo = computed(() => previewModeKey.value === 'matched_highlight')
const isAnyPreviewBackdrop = computed(() => previewModeKey.value === 'matched_highlight' || previewModeKey.value === 'starting')

const showBanner = computed(() => Boolean(overlayState.value && overlayState.value.bannerVisible !== false))

const highlightBoxes = computed(() => (
  Array.isArray(overlayState.value?.highlightBoxes) ? overlayState.value.highlightBoxes : []
))

const showHighlights = computed(() => Boolean(
  overlayState.value
  && overlayState.value.highlightsVisible === true
  && highlightBoxes.value.length > 0
))

const hasCustomBannerRect = computed(() => Boolean(
  overlayState.value?.bannerRect
  && Number(overlayState.value.bannerRect.width) > 0
  && Number(overlayState.value.bannerRect.height) > 0
  && (showHighlights.value || Number(overlayState.value.bannerRect.x) > 0 || Number(overlayState.value.bannerRect.y) > 0)
))

const bannerStyle = computed(() => {
  if (!hasCustomBannerRect.value) return {}
  const rect = overlayState.value.bannerRect
  return {
    left: `${Math.round(Number(rect.x || 0))}px`,
    top: `${Math.round(Number(rect.y || 0))}px`,
    width: `${Math.round(Number(rect.width))}px`,
    height: `${Math.round(Number(rect.height))}px`
  }
})

function highlightBoxStyle(box) {
  return {
    left: `${Math.round(Number(box.x || 0))}px`,
    top: `${Math.round(Number(box.y || 0))}px`,
    width: `${Math.max(12, Math.round(Number(box.width || 12)))}px`,
    height: `${Math.max(12, Math.round(Number(box.height || 12)))}px`
  }
}

function clearFadeTimer() {
  if (fadeTimer !== null) {
    clearTimeout(fadeTimer)
    fadeTimer = null
  }
}

// 双 RAF 给浏览器一次绘制机会。可见 DOM 回执不等于系统合成器已把像素送到显示器。
function reportVisibleFrame(id, appliedAt) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (overlayState.value?.id !== id || !showBanner.value || document.hidden ||
      !bannerElement.value?.getClientRects().length) return
    void electronApi.combat.notifyMechanicRollerFeedbackFrame(id, appliedAt, Date.now()).catch(() => {})
  }))
}

function applyBanner(data, { staticPreview = false } = {}) {
  if (!data || data.visible === false) {
    clearFadeTimer()
    isFading.value = false
    overlayState.value = null
    return
  }
  const prev = overlayState.value
  const sameSession = Boolean(prev && data.id != null && prev.id === data.id)
  const sameRevision = sameSession && (data.revision == null || prev.revision === data.revision)
  if (!staticPreview && sameRevision) {
    return
  }
  overlayState.value = { ...data }
  if (sameSession) {
    if (data.bannerVisible === false) {
      clearFadeTimer()
      isFading.value = false
    }
    return
  }
  clearFadeTimer()
  isFading.value = false
  if (!staticPreview && data.tone === 'matched') reportVisibleFrame(data.id, Date.now())
  if (!staticPreview && data.tone !== 'starting' && data.bannerVisible !== false) {
    const duration = Math.max(800, Number(data.durationMs || 4000))
    fadeTimer = setTimeout(() => {
      isFading.value = true
    }, Math.max(300, duration - 280))
  }
}

function syncPreviewFromRoute() {
  const previewKey = String(route.query?.preview || '').trim()
  previewModeKey.value = previewKey
  if (previewKey && PREVIEW_PRESETS[previewKey]) {
    applyBanner(PREVIEW_PRESETS[previewKey], { staticPreview: true })
  }
}

watch(() => route.query?.preview, () => {
  syncPreviewFromRoute()
})

const OVERLAY_ROOT_CLASS = 'mechanic-feedback-overlay-root'

onMounted(() => {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.add(OVERLAY_ROOT_CLASS)
  }
  syncPreviewFromRoute()
  removeListener = electronApi.combat.onMechanicRollerFeedbackUpdated?.(data => {
    applyBanner(data)
  }) || null
  if (!previewModeKey.value) {
    void Promise.resolve(electronApi.combat.notifyMechanicRollerFeedbackReady?.())
      .then(snapshot => {
        if (snapshot) applyBanner(snapshot)
      })
      .catch(() => {})
  }
})

onUnmounted(() => {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.remove(OVERLAY_ROOT_CLASS)
  }
  clearFadeTimer()
  removeListener?.()
})
</script>

<style>
html.mechanic-feedback-overlay-root,
html.mechanic-feedback-overlay-root body,
html.mechanic-feedback-overlay-root #app {
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  overflow: hidden;
  background: transparent !important;
}
</style>

<style scoped lang="less">
.mechanic-overlay-stage {
  position: fixed;
  inset: 0;
  pointer-events: none;
  user-select: none;
  overflow: hidden;

  &.is-preview-demo {
    background: radial-gradient(circle at 50% 45%, #1d222b 0%, #0d1016 100%);
  }
}

.preview-poe-backdrop {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.preview-poe-card {
  position: absolute;
  left: 330px;
  top: 196px;
  width: 380px;
  border: 2px solid #b58d3d;
  background: rgba(8, 8, 10, 0.96);
  box-shadow: 0 18px 46px rgba(0, 0, 0, 0.72);
  font-family: "Microsoft YaHei UI", "Segoe UI", sans-serif;
}

.preview-poe-header {
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
  font-weight: 700;
  color: #ffff77;
  background: linear-gradient(180deg, #3f3116 0%, #241b0c 100%);
  border-bottom: 1px solid #9e7a34;
}

.preview-poe-body {
  padding: 12px 18px 16px;
  text-align: center;
}

.preview-poe-divider {
  height: 1px;
  margin: 7px 14px 9px;
  background: linear-gradient(90deg, transparent, rgba(181, 141, 61, 0.7), transparent);
}

.preview-poe-line {
  height: 36px;
  line-height: 36px;
  font-size: 16px;
  color: #8888ff;

  &.is-guard {
    height: 24px;
    line-height: 24px;
    color: #c8c8c8;
    font-size: 14px;
  }
}

.mechanic-feedback-banner {
  position: fixed;
  inset: 0;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 13px 18px 15px 20px;
  overflow: hidden;
  pointer-events: none;
  user-select: none;
  color: #f8fafc;
  border-radius: 13px;
  border: 1px solid rgba(148, 163, 184, 0.42);
  background: linear-gradient(135deg, rgba(15, 21, 35, 0.96) 0%, rgba(19, 27, 44, 0.94) 100%);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  font-family: "Microsoft YaHei UI", "Segoe UI", sans-serif;
  animation: banner-in 0.18s cubic-bezier(0.22, 1, 0.36, 1) both;
  transition: opacity 0.26s ease, transform 0.26s ease;

  &.is-positioned {
    position: absolute;
    inset: auto;
  }

  &.is-fading {
    opacity: 0;
    transform: translateY(-6px);
  }
}

.accent-bar {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 5px;
  background: #94a3b8;
}

.icon-badge {
  flex: 0 0 38px;
  width: 38px;
  height: 38px;
  border-radius: 11px;
  display: grid;
  place-items: center;
  background: rgba(148, 163, 184, 0.16);
  color: #e2e8f0;

  svg {
    width: 22px;
    height: 22px;
  }
}

.spin-icon {
  animation: icon-spin 0.9s linear infinite;
}

.copy-col {
  min-width: 0;
  flex: 1;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.title-text {
  font-size: 15px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: 0.2px;
  color: #f8fafc;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.status-pill {
  flex: 0 0 auto;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.3px;
  background: rgba(148, 163, 184, 0.22);
  color: #e2e8f0;
}

.detail-text {
  margin: 4px 0 0;
  font-size: 12.5px;
  line-height: 1.35;
  color: #cbd5e1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.countdown-track {
  position: absolute;
  left: 5px;
  right: 0;
  bottom: 0;
  height: 3px;
  overflow: hidden;
  background: rgba(148, 163, 184, 0.14);
}

.countdown-fill {
  display: block;
  height: 100%;
  width: 100%;
  transform-origin: left center;
  background: rgba(148, 163, 184, 0.7);
  animation-name: banner-countdown;
  animation-timing-function: linear;
  animation-fill-mode: forwards;
}

.countdown-indeterminate {
  display: block;
  height: 100%;
  width: 38%;
  border-radius: 999px;
  background: linear-gradient(90deg, transparent, #38bdf8 30%, #818cf8 70%, transparent);
  animation: banner-indeterminate 1.25s ease-in-out infinite;
}

.tone-starting {
  border-color: rgba(99, 102, 241, 0.78);
  background: linear-gradient(135deg, rgba(13, 21, 42, 0.96) 0%, rgba(20, 27, 54, 0.95) 100%);
  .accent-bar { background: linear-gradient(180deg, #38bdf8, #818cf8); }
  .icon-badge { background: rgba(99, 102, 241, 0.22); color: #93c5fd; }
  .status-pill { background: rgba(99, 102, 241, 0.26); color: #c7d2fe; }
  .detail-text { color: #dbeafe; }
}

.tone-matched {
  border-color: rgba(34, 197, 94, 0.72);
  background: linear-gradient(135deg, rgba(12, 29, 24, 0.96) 0%, rgba(16, 33, 28, 0.95) 100%);
  .accent-bar { background: linear-gradient(180deg, #4ade80, #16a34a); }
  .icon-badge { background: rgba(34, 197, 94, 0.2); color: #86efac; }
  .status-pill { background: rgba(34, 197, 94, 0.22); color: #86efac; }
  .countdown-fill { background: linear-gradient(90deg, #22c55e, #86efac); }
}

.tone-alert {
  border-color: rgba(249, 115, 22, 0.82);
  background: linear-gradient(135deg, rgba(36, 17, 14, 0.96) 0%, rgba(42, 20, 14, 0.95) 100%);
  .accent-bar { background: linear-gradient(180deg, #fb923c, #ef4444); }
  .icon-badge { background: rgba(249, 115, 22, 0.22); color: #fdba74; }
  .status-pill { background: rgba(239, 68, 68, 0.28); color: #fed7aa; }
  .detail-text { color: #ffedd5; }
  .countdown-fill { background: linear-gradient(90deg, #ef4444, #fb923c); }
}

.tone-warning {
  border-color: rgba(245, 158, 11, 0.76);
  background: linear-gradient(135deg, rgba(34, 24, 12, 0.96) 0%, rgba(40, 28, 14, 0.95) 100%);
  .accent-bar { background: linear-gradient(180deg, #fbbf24, #d97706); }
  .icon-badge { background: rgba(245, 158, 11, 0.2); color: #fde68a; }
  .status-pill { background: rgba(245, 158, 11, 0.24); color: #fde68a; }
  .countdown-fill { background: linear-gradient(90deg, #f59e0b, #fde68a); }
}

.tone-error {
  border-color: rgba(239, 68, 68, 0.8);
  background: linear-gradient(135deg, rgba(36, 14, 18, 0.96) 0%, rgba(42, 16, 22, 0.95) 100%);
  .accent-bar { background: linear-gradient(180deg, #f87171, #dc2626); }
  .icon-badge { background: rgba(239, 68, 68, 0.22); color: #fca5a5; }
  .status-pill { background: rgba(239, 68, 68, 0.26); color: #fecaca; }
  .countdown-fill { background: linear-gradient(90deg, #dc2626, #f87171); }
}

.tone-started {
  border-color: rgba(56, 189, 248, 0.72);
  background: linear-gradient(135deg, rgba(12, 24, 38, 0.96) 0%, rgba(16, 30, 48, 0.95) 100%);
  .accent-bar { background: linear-gradient(180deg, #38bdf8, #0284c7); }
  .icon-badge { background: rgba(56, 189, 248, 0.2); color: #7dd3fc; }
  .status-pill { background: rgba(56, 189, 248, 0.22); color: #bae6fd; }
  .countdown-fill { background: linear-gradient(90deg, #0284c7, #7dd3fc); }
}

.tone-info {
  border-color: rgba(148, 163, 184, 0.52);
  .accent-bar { background: #94a3b8; }
}

/* 命中词缀屏幕原位高亮框选 */
.affix-highlight-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.affix-highlight-box {
  position: absolute;
  box-sizing: border-box;
  border-radius: 6px;
  border: 2px solid rgba(52, 211, 153, 0.96);
  background: rgba(16, 185, 129, 0.09);
  box-shadow:
    0 0 0 1px rgba(6, 78, 59, 0.62),
    0 0 16px rgba(52, 211, 153, 0.54),
    inset 0 0 8px rgba(52, 211, 153, 0.16);
  animation: highlight-pop 0.18s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.hl-corner {
  position: absolute;
  width: 7px;
  height: 7px;
  border-color: #a7f3d0;
  border-style: solid;
  pointer-events: none;
}

.hl-tl {
  top: -2px;
  left: -2px;
  border-width: 2px 0 0 2px;
  border-top-left-radius: 4px;
}

.hl-tr {
  top: -2px;
  right: -2px;
  border-width: 2px 2px 0 0;
  border-top-right-radius: 4px;
}

.hl-bl {
  bottom: -2px;
  left: -2px;
  border-width: 0 0 2px 2px;
  border-bottom-left-radius: 4px;
}

.hl-br {
  bottom: -2px;
  right: -2px;
  border-width: 0 2px 2px 0;
  border-bottom-right-radius: 4px;
}

.hl-badge.is-left {
  left: auto;
  right: calc(100% + 7px);
}

.hl-badge {
  position: absolute;
  left: calc(100% + 7px);
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 7px 0 5px;
  border-radius: 999px;
  border: 1px solid rgba(52, 211, 153, 0.82);
  background: rgba(6, 28, 22, 0.92);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.55);
  color: #6ee7b7;
  font-family: "Microsoft YaHei UI", "Segoe UI", sans-serif;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;

  svg {
    width: 12px;
    height: 12px;
    flex: 0 0 auto;
  }
}

@keyframes banner-in {
  from {
    opacity: 0.72;
    transform: translateY(-4px) scale(0.992);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes banner-countdown {
  from { transform: scaleX(1); }
  to { transform: scaleX(0); }
}

@keyframes banner-indeterminate {
  0% { transform: translateX(-110%); }
  100% { transform: translateX(300%); }
}

@keyframes icon-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

@keyframes highlight-pop {
  from {
    opacity: 0.72;
    transform: scale(0.985);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}
</style>
