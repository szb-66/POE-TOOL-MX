<template>
  <div class="overlay-container" :class="{
    'has-content': hasContent,
    'has-drag-handle': allowDrag,
    'operation-log-expanded': operationLogExpanded
  }">
    <div
      v-if="allowDrag"
      class="overlay-drag-handle"
      title="拖动浮窗"
      @pointerdown="drag.pointerDown"
      @pointermove="drag.pointerMove"
      @pointerup="drag.pointerUp"
      @pointercancel="drag.pointerUp"
    >
      <span></span><span></span><span></span>
    </div>

    <OverlayFailureBanner
      :stop-reason="stopReason"
      :failure-detail="failureDetail"
      :is-stopped="isStopped"
      :is-restarting="isRestarting"
      :can-relocate="canRelocate"
      :can-retry="canRetry"
      :can-resume-batch="canResumeBatch"
      :can-rescan="canRescan"
      @relocate="$emit('relocate')"
      @retry="$emit('retry')"
      @resume-batch="$emit('resume-batch')"
      @rescan="$emit('rescan')"
      @close="$emit('close')"
    />

    <!-- 背景层 -->
    <div v-if="backgroundMedia !== 'none'" class="background-layer" :style="backgroundStyle">
      <video
        v-if="backgroundMedia === 'video'"
        ref="bgVideoRef"
        :src="formattedBackgroundPath"
        autoplay
        loop
        muted
        class="bg-video"
      ></video>
    </div>

    <!-- 遮罩层 -->
    <div class="mask-layer" :style="maskStyle"></div>

    <OverlayCurrencyAndBatch
      :currency-usage-entries="currencyUsageEntries"
      :show-zero-currency-usage="showZeroCurrencyUsage"
      :batch-progress="batchProgress"
    />

    <!-- 地图制作模式 -->
    <OverlayMapStats
      v-if="isMapMode && hasContent"
      :rolling-target-label="rollingTargetLabel"
      :map-stats="mapStats"
      :is-completed="isCompleted"
      :is-stopped="isStopped"
      :stop-reason="stopReason"
      :emergency-stop-shortcut="emergencyStopShortcut"
      @confirm="$emit('confirm')"
      @close="$emit('close')"
    />

    <!-- 物品制作模式 -->
    <div v-else-if="hasContent" class="overlay-content">
      <div class="item-header">
        <span :class="rarityClass">{{ itemInfo.displayName || itemInfo.name }}</span>
        <div class="item-subheader">
          <span class="item-base">
            {{ itemInfo.displayBaseName || itemInfo.baseName }}{{ itemInfo.level ? '-' + itemInfo.level : '' }}
          </span>
        </div>
      </div>

      <div class="mods-container">
        <div v-if="itemInfo.implicitMods?.length" class="implicit-section">
          <div class="implicit-heading">隐式词缀</div>
          <div
            v-for="(mod, index) in itemInfo.implicitMods"
            :key="'imp-' + index"
            class="mod-line"
            :class="{ 'matched-highlight': itemInfo.eldritchImplicitMatch && mod === itemInfo.matchedEldritchText }"
          >
            <span class="mod-text">{{ itemInfo.displayImplicitMods?.[index] || mod }}</span>
          </div>
        </div>

        <div
          v-for="(mod, index) in displayedModifiers"
          :key="`${mod.type}-${mod.name}-${index}`"
          class="mod-line"
          :class="{ 'matched-highlight': isModMatched(mod), 'fractured-mod': mod.type === 'fractured' }"
        >
          <span class="mod-tier" :class="[craftingModifierAffixType(mod), { fractured: mod.type === 'fractured' }]">
            {{ craftingModifierTierLabel(mod) }}
          </span>
          <span v-if="mod.type === 'fractured'" class="fractured-badge">破碎</span>
          <span class="mod-text">{{ mod.displayText || mod.text }}</span>
          <span v-if="mod.tags && mod.tags.length" class="mod-tags">
            {{ mod.tags.join(', ') }}
          </span>
        </div>

        <div v-if="displayedModifiers.length === 0">
          <div
            v-for="(mod, index) in itemInfo.explicitMods"
            :key="'exp-' + index"
            class="mod-line"
            :class="{ 'matched-highlight': isModMatched(mod) }"
          >
            <span class="mod-text">{{ itemInfo.displayExplicitMods?.[index] || mod }}</span>
          </div>
        </div>
      </div>

      <div class="status-footer">
        <span v-if="isCompleted && batchProgress" class="match-success">批量制作已完成</span>
        <span v-else-if="isCompleted && itemInfo.eldritchImplicitMatch" class="match-success">古灵隐式命中：{{ itemInfo.matchedEldritchTargetName }}</span>
        <span v-else-if="isCompleted && itemInfo.affixMatch" class="match-success">词缀匹配成功</span>
        <span v-else-if="isCompleted && itemInfo.socketMatch" class="match-success">插槽匹配成功</span>
        <span v-else-if="isCompleted" class="match-success">已完成</span>
        <span v-else-if="isStopped" class="match-stopped">已停止</span>
        <span v-else class="match-pending">
          <span class="pulse-dot" aria-hidden="true"></span>
          <span>制作中 · 按 <kbd class="overlay-kbd">{{ emergencyStopShortcut }}</kbd> 随时急停</span>
        </span>
      </div>

      <div v-if="isCompleted" class="completion-actions">
        <el-button type="primary" size="small" :loading="isRestarting" @click="$emit('restart')">
          重新开始
        </el-button>
        <el-button type="success" size="small" :disabled="isRestarting" @click="$emit('confirm')">
          确认完成
        </el-button>
      </div>

      <div v-if="isStopped && !isCompleted && !stopReason" class="completion-actions">
        <el-button type="danger" size="small" @click="$emit('close')">
          关闭
        </el-button>
      </div>
    </div>

    <div v-else class="overlay-placeholder">
      <div v-if="isCompleted || isStopped" class="status-footer">
        <span v-if="isCompleted" class="match-success">{{ batchProgress ? '批量制作已完成' : '已完成' }}</span>
        <span v-else class="match-stopped">已停止</span>
      </div>
      <span v-else class="placeholder-text">等待物品信息...</span>
      <div v-if="isCompleted" class="completion-actions">
        <el-button type="primary" size="small" :loading="isRestarting" @click="$emit('restart')">
          重新开始
        </el-button>
        <el-button type="success" size="small" :disabled="isRestarting" @click="$emit('confirm')">
          确认完成
        </el-button>
      </div>
      <div v-else-if="!stopReason" ref="placeholderCloseRef" class="placeholder-actions">
        <el-button type="danger" circle size="small" title="关闭" @click="$emit('close')">
          <el-icon><Close /></el-icon>
        </el-button>
      </div>
    </div>

    <OverlayOperationLog
      :logs="logs"
      :expanded="operationLogExpanded"
      @toggle="$emit('toggle-operation-log')"
    />
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Close } from '@element-plus/icons-vue'
import { electronApi } from '@/api/electron'
import { createOverlayDrag } from '@/utils/useOverlayDrag'
import { normalizeOverlaySettings, overlayBackgroundMedia } from '../../../../shared/overlayBackground.js'
import { CRAFTING_CURRENCY_CATALOG, normalizeCurrencyUsage } from '../../../../shared/craftingCurrencyCatalog.js'
import { CRAFTING_CURRENCY_ICONS } from '../craftingCurrencyIcons.js'
import {
  craftingModifierAffixType,
  craftingModifierTierLabel,
  craftingPanelModifiers
} from '../craftingPanelModifiers.js'
import OverlayFailureBanner from './OverlayFailureBanner.vue'
import OverlayCurrencyAndBatch from './OverlayCurrencyAndBatch.vue'
import OverlayMapStats from './OverlayMapStats.vue'
import OverlayOperationLog from './OverlayOperationLog.vue'

const props = defineProps({
  itemInfo: { type: Object, default: null },
  settings: {
    type: Object,
    default: () => ({
      backgroundMode: 'none',
      backgroundPath: '',
      blur: 4,
      maskOpacity: 0.5
    })
  },
  logs: { type: Array, default: () => [] },
  operationLogExpanded: { type: Boolean, default: false },
  currencyUsage: { type: Object, default: () => ({}) },
  isCompleted: { type: Boolean, default: false },
  isStopped: { type: Boolean, default: false },
  isRestarting: { type: Boolean, default: false },
  canRetry: { type: Boolean, default: false },
  canResumeBatch: { type: Boolean, default: false },
  canRescan: { type: Boolean, default: false },
  canRelocate: { type: Boolean, default: false },
  failureDetail: { type: Object, default: null },
  stopReason: { type: String, default: '' },
  allowDrag: { type: Boolean, default: false },
  mapStats: { type: Object, default: null },
  batchProgress: { type: Object, default: null },
  emergencyStopShortcut: { type: String, default: 'Alt+3' }
})

defineEmits(['confirm', 'restart', 'retry', 'resume-batch', 'rescan', 'relocate', 'toggle-operation-log', 'close'])

const drag = createOverlayDrag((message) => electronApi.window.moveOverlay(message))
const bgVideoRef = ref(null)
const placeholderCloseRef = ref(null)

function syncInteractiveHitRegions() {
  const showPlaceholderClose = !hasContent.value && !props.isCompleted && !props.isStopped && !props.stopReason
  let placeholderCloseRect = null
  if (showPlaceholderClose && placeholderCloseRef.value?.getBoundingClientRect) {
    const rect = placeholderCloseRef.value.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      const pad = 4
      placeholderCloseRect = {
        x: Math.max(0, Math.floor(rect.left - pad)),
        y: Math.max(0, Math.floor(rect.top - pad)),
        width: Math.ceil(rect.width + pad * 2),
        height: Math.ceil(rect.height + pad * 2)
      }
    }
  }
  const payload = {
    operationLogExpanded: Boolean(props.operationLogExpanded),
    placeholderCloseRect
  }
  if (electronApi?.window?.syncOverlayInteractiveState) {
    electronApi.window.syncOverlayInteractiveState(payload)
  } else if (typeof window !== 'undefined' && window.electronAPI?.syncCraftingOverlayInteractiveState) {
    window.electronAPI.syncCraftingOverlayInteractiveState(payload)
  }
}

function scheduleInteractiveHitSync() {
  void nextTick(() => syncInteractiveHitRegions())
}

function syncBackgroundVideoPlayback() {
  const video = bgVideoRef.value
  if (!video) return
  if (typeof document !== 'undefined' && document.hidden) {
    try { video.pause?.() } catch {}
    return
  }
  if (backgroundMedia.value === 'video') {
    try { video.play?.()?.catch?.(() => {}) } catch {}
  }
}

function pauseBackgroundVideo() {
  const video = bgVideoRef.value
  if (!video) return
  try { video.pause?.() } catch {}
}

onMounted(() => {
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', syncBackgroundVideoPlayback)
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', pauseBackgroundVideo)
  }
  scheduleInteractiveHitSync()
})

onBeforeUnmount(() => {
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', syncBackgroundVideoPlayback)
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('pagehide', pauseBackgroundVideo)
  }
  pauseBackgroundVideo()
})

function setIgnoreMouseEvents(ignore, forward = false) {
  const options = { forward: Boolean(typeof forward === 'object' ? forward.forward : forward) }
  if (electronApi && electronApi.setIgnoreMouseEvents) {
    electronApi.setIgnoreMouseEvents(ignore, options)
  } else if (window.electronAPI && window.electronAPI.setIgnoreMouseEvents) {
    window.electronAPI.setIgnoreMouseEvents(ignore, options)
  }
}

watch(() => props.isCompleted, (v) => {
  if (v) setIgnoreMouseEvents(false, { forward: false })
  else if (!props.isStopped) setIgnoreMouseEvents(true, { forward: false })
})

watch(() => props.isStopped, (v) => {
  if (v) setIgnoreMouseEvents(false, { forward: false })
  else if (!props.isCompleted) setIgnoreMouseEvents(true, { forward: false })
})

watch(
  [() => props.operationLogExpanded, () => props.isCompleted, () => props.isStopped, () => props.stopReason, () => props.itemInfo, () => props.mapStats],
  () => scheduleInteractiveHitSync()
)

const isMapMode = computed(() => (
  ['异界地图', '地图', '海图', '契约', '蓝图'].includes(props.itemInfo?.category) || props.mapStats !== null
))

const rollingTargetLabel = computed(() => (
  props.itemInfo?.rollingTarget === 'heist' || ['契约', '蓝图'].includes(props.itemInfo?.category)
    ? '契约蓝图'
    : props.itemInfo?.rollingTarget === 'chart' || props.itemInfo?.category === '海图'
      ? '航海海图'
      : '地图'
))

const currencyUsageEntries = computed(() => {
  const usage = normalizeCurrencyUsage(props.currencyUsage)
  return CRAFTING_CURRENCY_CATALOG.flatMap((currency) => usage[currency.key]
    ? [{ ...currency, amount: usage[currency.key], icon: CRAFTING_CURRENCY_ICONS[currency.key] }]
    : [])
})

const showZeroCurrencyUsage = computed(() => (
  (props.isCompleted || props.isStopped) && currencyUsageEntries.value.length === 0
))

const displayedModifiers = computed(() => craftingPanelModifiers(props.itemInfo || {}))

const hasContent = computed(() => {
  if (isMapMode.value) {
    return Boolean(props.itemInfo?.category || props.itemInfo?.name || props.itemInfo?.baseName || props.mapStats)
  }
  return Boolean(props.itemInfo && (props.itemInfo.name || props.itemInfo.baseName))
})

const mapStats = computed(() => props.mapStats || props.itemInfo?.mapStats || null)

const rarityClass = computed(() => {
  if (!props.itemInfo) return ''
  switch (props.itemInfo.rarity) {
    case '普通': return 'rarity-normal'
    case '魔法': return 'rarity-magic'
    case '稀有': return 'rarity-rare'
    case '传奇': return 'rarity-unique'
    default: return ''
  }
})

const effectiveSettings = computed(() => normalizeOverlaySettings(props.settings))
const backgroundMedia = computed(() => overlayBackgroundMedia(effectiveSettings.value))

function formatBackgroundPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return filePath
  const normalizedPath = filePath.replace(/\\/g, '/')
  if (/^(https?|exile-media):\/\//i.test(normalizedPath) || /^(data|blob):/i.test(normalizedPath)) return normalizedPath
  const bgMatch = normalizedPath.match(/(?:^|\/)backgrounds\/([^/?#]+)$/i)
  if (bgMatch) {
    try {
      return `exile-media://backgrounds/${encodeURIComponent(decodeURIComponent(bgMatch[1]))}`
    } catch {
      // 文件名含非常规百分号编码时回退为直接编码
      return `exile-media://backgrounds/${encodeURIComponent(bgMatch[1])}`
    }
  }
  if (/^file:\/\//i.test(normalizedPath)) return normalizedPath
  if (/^[A-Za-z]:/.test(normalizedPath)) return `file:///${normalizedPath}`
  if (normalizedPath.startsWith('/') && !normalizedPath.startsWith('//')) return `file://${normalizedPath}`
  return normalizedPath
}

const formattedBackgroundPath = computed(() => {
  return formatBackgroundPath(effectiveSettings.value.backgroundPath)
})

const backgroundStyle = computed(() => {
  const style = { filter: `blur(${effectiveSettings.value.blur}px)` }
  if (backgroundMedia.value === 'image') {
    style.backgroundImage = `url("${formattedBackgroundPath.value}")`
  }
  return style
})

const maskStyle = computed(() => ({
  background: `rgba(0, 0, 0, ${effectiveSettings.value.maskOpacity})`
}))

function isModMatched(mod) {
  if (!props.isCompleted || !props.itemInfo || !props.itemInfo.affixMatch) return false
  const matchedTexts = props.itemInfo.matchedModTexts || []
  if (matchedTexts.length === 0) return false
  if (typeof mod === 'string') return matchedTexts.includes(mod)
  return (mod.text && matchedTexts.includes(mod.text)) || (mod.name && matchedTexts.includes(mod.name))
}
</script>

<style lang="less" scoped>
.matched-highlight {
  border: 1px solid var(--success-color);
  border-radius: var(--overlay-radius-sm);
  background-color: color-mix(in srgb, var(--success-color) 16%, transparent);
  margin: 0 -4px;
  padding: 0 4px;
}

.overlay-container {
  position: relative;
  width: 100%;
  height: 100%;
  padding: var(--overlay-space-3);
  box-sizing: border-box;
  border: 1px solid var(--overlay-border);
  border-radius: var(--overlay-radius-md);
  box-shadow: var(--overlay-shadow);
  clip-path: inset(0 round var(--overlay-radius-md));
  color: var(--text-primary);
  font-family: var(--font-ui);
  font-size: var(--overlay-font-size);
  overflow: hidden;
  user-select: none;
  z-index: 1;

  .background-layer {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    background-position: center center;
    background-repeat: no-repeat;
    background-size: cover;
    background-color: rgba(0, 0, 0, 0.3);
    z-index: -2;
    overflow: hidden;
    border-radius: inherit;

    .bg-video {
      width: 100%;
      height: 100%;
      object-fit: cover;
      border-radius: inherit;
    }
  }

  .mask-layer {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    z-index: -1;
    pointer-events: none;
    border-radius: inherit;
  }
}

.overlay-container.has-drag-handle {
  padding-top: calc(24px + var(--overlay-space-1));
}

.overlay-drag-handle {
  position: absolute;
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  width: 72px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  cursor: grab;
  pointer-events: auto;
  touch-action: none;
  user-select: none;
  -webkit-app-region: no-drag;
  z-index: 100;

  &::before {
    position: absolute;
    width: 46px;
    height: 16px;
    box-sizing: border-box;
    border: 1px solid var(--overlay-border);
    border-radius: var(--overlay-radius-md);
    background: var(--overlay-surface);
    content: '';
  }

  &:active { cursor: grabbing; }

  span {
    z-index: 1;
    width: 3px;
    height: 3px;
    border-radius: 50%;
    background: var(--brand-color);
  }
}

.overlay-content {
  display: flex;
  flex-direction: column;
  gap: var(--overlay-space-3);
  padding-bottom: 38px;
}

.operation-log-expanded :deep(.overlay-content),
.operation-log-expanded .overlay-content {
  padding-bottom: 170px;
}

.item-header {
  display: flex;
  flex-direction: column;
  align-items: center;
  font-weight: bold;
  border-bottom: 1px solid var(--border-base);
  padding-bottom: 4px;

  .rarity-normal { color: #c8c8c8; }
  .rarity-magic { color: #8888ff; }
  .rarity-rare { color: #ffff77; }
  .rarity-unique { color: #af6025; }

  .item-subheader {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.9em;
    color: var(--text-regular);
  }
}

.mods-container {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.implicit-section {
  display: grid;
  gap: 2px;
  margin-bottom: 5px;

  .implicit-heading {
    color: #c69bff;
    font-size: 11px;
    font-weight: 700;
  }
}

.mod-line {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  line-height: 1.4;
}

.mod-tier {
  font-family: var(--font-numeric);
  padding: 0 4px;
  border-radius: 2px;
  font-size: 10px;

  &.prefix { background: rgba(64, 128, 255, 0.3); color: #aaddff; }
  &.suffix { background: rgba(255, 64, 64, 0.3); color: #ffaaaa; }
  &.fractured { background: rgba(190, 150, 65, 0.3); color: #f2d58a; }
}

.fractured-badge {
  flex: none;
  padding: 0 4px;
  border: 1px solid rgba(242, 213, 138, 0.7);
  border-radius: 2px;
  color: #f2d58a;
  font-size: 10px;
  line-height: 1.4;
}

.mod-text { flex: 1; color: var(--text-primary); }
.mod-tags { font-size: 10px; color: var(--text-secondary); }

.status-footer {
  margin-top: 4px;
  text-align: center;
  font-weight: 700;

  .match-success { color: var(--success-color); }
  .match-stopped { color: var(--danger-color); }
  .match-pending { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 3px 8px; border: 1px solid var(--overlay-border); border-radius: var(--overlay-radius-sm); background: var(--overlay-hint-bg); color: var(--brand-color); font-size: var(--overlay-font-size-small); font-weight: 600; }
}

.pulse-dot { width: 6px; height: 6px; flex: none; border-radius: 50%; background: var(--brand-color); box-shadow: 0 0 6px color-mix(in srgb, var(--brand-color) 70%, transparent); animation: overlay-pulse 1.6s ease-in-out infinite; }
.overlay-kbd { display: inline-block; padding: 0 4px; margin: 0 1px; border: 1px solid var(--overlay-kbd-border); border-radius: 3px; background: var(--overlay-kbd-bg); color: var(--text-primary); font-family: var(--font-numeric); font-size: 10px; font-weight: 700; line-height: 1.45; }
@keyframes overlay-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.4; transform: scale(0.82); } }

.completion-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: var(--overlay-space-2);
  max-width: 100%;
  box-sizing: border-box;
  margin-top: 8px;
  pointer-events: auto;

  :deep(.el-button) {
    margin-left: 0;
    max-width: 100%;
  }
}

.overlay-placeholder {
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 10px;
  height: 100%;
  color: var(--text-secondary);
  font-style: italic;
  padding-bottom: 20px;
  pointer-events: auto;

  .status-footer,
  .completion-actions { font-style: normal; }
}

.placeholder-actions {
  opacity: 0.6;
  transition: opacity 0.3s;
  &:hover { opacity: 1; }
}
</style>
