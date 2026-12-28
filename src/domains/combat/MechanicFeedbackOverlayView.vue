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
  border: 1px solid #9e7a34;
  background: rgba(8, 8, 10, 0.96);
  box-shadow: 0 18px 46px rgba(0, 0, 0, 0.8);
  font-family: "Microsoft YaHei UI", "Segoe UI", sans-serif;
}

.preview-poe-header {
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 26px;
  font-size: 18px;
  font-weight: 700;
  color: #ffff77;
  text-shadow: 1px 1px 2px #000;
  border-image: url('../priceCheck/art/rare.png') 0 58 fill / 0 26px stretch;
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
  gap: 12px;
  padding: 10px 16px 12px 14px;
  overflow: hidden;
  pointer-events: none;
  user-select: none;
  color: #e4d6b9;
  border-radius: 0;
  border: 1px solid #846037;
  background:
    linear-gradient(90deg, rgba(24, 18, 12, 0.96) 0%, rgba(10, 10, 11, 0.95) 100%),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.78), inset 0 0 0 1px rgba(255, 220, 132, 0.1);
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
  width: 3px;
  background: linear-gradient(180deg, #ffdc84, #846037);
}

.icon-badge {
  position: relative;
  flex: 0 0 42px;
  width: 42px;
  height: 42px;
  border-radius: 0;
  display: grid;
  place-items: center;
  background: url('../../assets/images/poe-native/banner-crest-frame.png') center / contain no-repeat;
  color: #ffe581;
  filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.72));

  svg {
    width: 19px;
    height: 19px;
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
  font-size: 14px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: 0.2px;
  color: #ffe581;
  text-shadow: 0 1px 2px #000;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.status-pill {
  flex: 0 0 auto;
  padding: 1px 7px;
  border-radius: 0;
  border: 1px solid rgba(132, 96, 55, 0.72);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.3px;
  background: rgba(18, 14, 10, 0.92);
  color: #ffdc84;
  text-shadow: 0 1px 1px #000;
}

.detail-text {
  margin: 3px 0 0;
  font-size: 12px;
  line-height: 1.35;
  color: #cbb990;
  text-shadow: 0 1px 1px rgba(0, 0, 0, 0.85);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.countdown-track {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 3px;
  overflow: hidden;
  background: rgba(132, 96, 55, 0.22);
}

.countdown-fill {
  display: block;
  height: 100%;
  width: 100%;
  transform-origin: left center;
  background: linear-gradient(90deg, #9a6c2f, #ffdc84);
  animation-name: banner-countdown;
  animation-timing-function: linear;
  animation-fill-mode: forwards;
}

.countdown-indeterminate {
  display: block;
  height: 100%;
  width: 38%;
  border-radius: 0;
  background: linear-gradient(90deg, transparent, #9a6c2f 25%, #ffdc84 65%, transparent);
  animation: banner-indeterminate 1.25s ease-in-out infinite;
}

.tone-starting {
  border-color: #9e753e;
  background:
    linear-gradient(90deg, rgba(28, 22, 14, 0.96) 0%, rgba(11, 10, 10, 0.95) 100%),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  .accent-bar { background: linear-gradient(180deg, #ffdc84, #846037); }
  .icon-badge { color: #ffdc84; }
  .title-text { color: #ffe581; }
  .status-pill { border-color: rgba(197, 152, 82, 0.7); color: #ffdc84; }
  .detail-text { color: #d6c5a1; }
}

.tone-matched {
  border-color: #5ea878;
  background:
    linear-gradient(90deg, rgba(16, 32, 22, 0.96) 0%, rgba(10, 14, 12, 0.95) 100%),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  .accent-bar { background: linear-gradient(180deg, #8be8b3, #2d8f59); }
  .icon-badge { color: #8be8b3; }
  .title-text { color: #c7f7d8; }
  .status-pill { border-color: rgba(139, 232, 179, 0.6); background: rgba(12, 28, 18, 0.92); color: #8be8b3; }
  .detail-text { color: #c7e0cf; }
  .countdown-fill { background: linear-gradient(90deg, #2d8f59, #8be8b3); }
}

.tone-alert {
  border-color: #b56532;
  background:
    linear-gradient(90deg, rgba(40, 20, 12, 0.96) 0%, rgba(16, 10, 9, 0.95) 100%),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  .accent-bar { background: linear-gradient(180deg, #ffba70, #b85324); }
  .icon-badge { color: #ffb46b; }
  .title-text { color: #ffd4a3; }
  .status-pill { border-color: rgba(255, 180, 107, 0.6); background: rgba(34, 16, 10, 0.92); color: #ffb46b; }
  .detail-text { color: #e2c5a6; }
  .countdown-fill { background: linear-gradient(90deg, #b85324, #ffba70); }
}

.tone-warning {
  border-color: #b57e32;
  background:
    linear-gradient(90deg, rgba(36, 25, 12, 0.96) 0%, rgba(15, 12, 9, 0.95) 100%),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  .accent-bar { background: linear-gradient(180deg, #ffdc84, #a86b24); }
  .icon-badge { color: #ffdc84; }
  .title-text { color: #ffe8b3; }
  .status-pill { border-color: rgba(255, 220, 132, 0.58); background: rgba(30, 21, 10, 0.92); color: #ffdc84; }
  .detail-text { color: #dfd0ae; }
  .countdown-fill { background: linear-gradient(90deg, #a86b24, #ffdc84); }
}

.tone-error {
  border-color: #a63d3d;
  background:
    linear-gradient(90deg, rgba(44, 14, 16, 0.96) 0%, rgba(16, 9, 10, 0.95) 100%),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  .accent-bar { background: linear-gradient(180deg, #ff8e88, #9e2e2e); }
  .icon-badge { color: #ff8e88; }
  .title-text { color: #ffc2bd; }
  .status-pill { border-color: rgba(255, 142, 136, 0.58); background: rgba(36, 12, 14, 0.92); color: #ff8e88; }
  .detail-text { color: #e0bdbc; }
  .countdown-fill { background: linear-gradient(90deg, #9e2e2e, #ff8e88); }
}

.tone-started {
  border-color: #846037;
  background:
    linear-gradient(90deg, rgba(24, 18, 12, 0.96) 0%, rgba(10, 10, 11, 0.95) 100%),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  .accent-bar { background: linear-gradient(180deg, #ffdc84, #846037); }
  .icon-badge { color: #ffe581; }
  .title-text { color: #ffe581; }
  .status-pill { border-color: rgba(132, 96, 55, 0.72); color: #ffdc84; }
  .countdown-fill { background: linear-gradient(90deg, #9a6c2f, #ffdc84); }
}

.tone-info {
  border-color: #846037;
  .accent-bar { background: linear-gradient(180deg, #cbb990, #6b4e2c); }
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
  border-radius: 0;
  border: 1.5px solid #8be8b3;
  background: rgba(68, 186, 124, 0.14);
  box-shadow:
    0 0 0 1px rgba(9, 26, 18, 0.72),
    0 0 12px rgba(139, 232, 179, 0.34),
    inset 0 0 8px rgba(139, 232, 179, 0.2);
  animation: highlight-pop 0.18s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.hl-corner {
  position: absolute;
  width: 7px;
  height: 7px;
  border-color: #c7f7d8;
  border-style: solid;
  pointer-events: none;
}

.hl-tl {
  top: -2px;
  left: -2px;
  border-width: 2px 0 0 2px;
}

.hl-tr {
  top: -2px;
  right: -2px;
  border-width: 2px 2px 0 0;
}

.hl-bl {
  bottom: -2px;
  left: -2px;
  border-width: 0 0 2px 2px;
}

.hl-br {
  bottom: -2px;
  right: -2px;
  border-width: 0 2px 2px 0;
}

.hl-badge.is-left {
  left: auto;
  right: calc(100% + 8px);
}

.hl-badge {
  position: absolute;
  left: calc(100% + 8px);
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 7px 0 5px;
  border-radius: 0;
  border: 1px solid #8be8b3;
  background: rgba(9, 26, 18, 0.95);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.65);
  color: #8be8b3;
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
