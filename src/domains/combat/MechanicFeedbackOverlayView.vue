<template>
  <main
    v-if="banner"
    class="mechanic-feedback-banner"
    :class="[`tone-${banner.tone || 'info'}`, { 'is-fading': isFading }]"
    role="status"
    aria-live="polite"
  >
    <div class="accent-bar" aria-hidden="true" />
    <div class="icon-badge" aria-hidden="true">
      <svg v-if="banner.tone === 'matched'" viewBox="0 0 24 24" fill="none">
        <path d="M5 13l4.2 4.2L19 7.5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <svg v-else-if="banner.tone === 'alert' || banner.tone === 'warning'" viewBox="0 0 24 24" fill="none">
        <path d="M12 3.8L21 19.5H3L12 3.8Z" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round" />
        <path d="M12 9.4v4.6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
        <circle cx="12" cy="16.8" r="1.15" fill="currentColor" />
      </svg>
      <svg v-else-if="banner.tone === 'error'" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2.1" />
        <path d="M9 9l6 6M15 9l-6 6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
      </svg>
      <svg v-else-if="banner.tone === 'started'" viewBox="0 0 24 24" fill="none">
        <path d="M13 2.8L4.8 13.4h6.4L10.6 21.2L19.2 10.6h-6.4L13 2.8Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
      </svg>
      <svg v-else viewBox="0 0 24 24" fill="none">
        <rect x="6.5" y="6.5" width="11" height="11" rx="2.2" stroke="currentColor" stroke-width="2.2" />
      </svg>
    </div>

    <div class="copy-col">
      <div class="title-row">
        <strong class="title-text">{{ banner.title }}</strong>
        <span v-if="banner.badge" class="status-pill">{{ banner.badge }}</span>
      </div>
      <p class="detail-text">{{ banner.detail }}</p>
    </div>

    <div class="countdown-track" aria-hidden="true">
      <span
        :key="banner.id"
        class="countdown-fill"
        :style="{ animationDuration: `${Math.max(800, Number(banner.durationMs || 4000))}ms` }"
      />
    </div>
  </main>
</template>

<script setup>
import { onMounted, onUnmounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { electronApi } from '../../api/electron.js'

const route = useRoute()
const banner = ref(null)
const isFading = ref(false)
let removeListener = null
let fadeTimer = null

const PREVIEW_PRESETS = Object.freeze({
  missing_currency: {
    id: 1,
    tone: 'alert',
    badge: '缺少通货',
    title: '玩法洗词已停止：缺少对应通货（混沌石）',
    detail: '本次已操作 1 次，请补充背包对应通货后重新启动',
    durationMs: 5000
  },
  matched: {
    id: 2,
    tone: 'matched',
    badge: '已达标',
    title: '玩法洗词完成：已命中【高生成率单核】（共 14 次）',
    detail: '已洗出目标词条（命中组合「高生成率单核」：神圣动物生成率提高 92%）',
    durationMs: 4500
  },
  started: {
    id: 3,
    tone: 'started',
    badge: '已启动',
    title: '玩法洗词已启动（按 Alt+3 急停）',
    detail: '运行期间请勿移动鼠标，命中心仪词条后将自动停止',
    durationMs: 1600
  }
})

function clearFadeTimer() {
  if (fadeTimer !== null) {
    clearTimeout(fadeTimer)
    fadeTimer = null
  }
}

function applyBanner(data, { staticPreview = false } = {}) {
  if (!data || data.visible === false) {
    clearFadeTimer()
    isFading.value = false
    banner.value = null
    return
  }
  if (!staticPreview && banner.value && data.id != null && banner.value.id === data.id) {
    return
  }
  clearFadeTimer()
  isFading.value = false
  banner.value = { ...data }
  if (!staticPreview) {
    const duration = Math.max(800, Number(data.durationMs || 4000))
    fadeTimer = setTimeout(() => {
      isFading.value = true
    }, Math.max(300, duration - 280))
  }
}

onMounted(() => {
  const previewKey = String(route.query?.preview || '').trim()
  if (previewKey && PREVIEW_PRESETS[previewKey]) {
    applyBanner(PREVIEW_PRESETS[previewKey], { staticPreview: true })
  }
  removeListener = electronApi.combat.onMechanicRollerFeedbackUpdated?.(data => {
    applyBanner(data)
  }) || null
  if (!previewKey) {
    void Promise.resolve(electronApi.combat.notifyMechanicRollerFeedbackReady?.())
      .then(snapshot => {
        if (snapshot) applyBanner(snapshot)
      })
      .catch(() => {})
  }
})

onUnmounted(() => {
  clearFadeTimer()
  removeListener?.()
})
</script>

<style>
html, body, #app {
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  overflow: hidden;
  background: transparent !important;
}
</style>

<style scoped lang="less">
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

@keyframes banner-in {
  from {
    opacity: 0;
    transform: translateY(-8px) scale(0.985);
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
</style>
