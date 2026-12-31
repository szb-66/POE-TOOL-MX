<template>
  <div class="overlay-container" :class="{
    'has-content': hasContent,
    'has-drag-handle': allowDrag,
    'operation-log-expanded': operationLogExpanded
  }">
    <header
      class="craft-header-bar"
      :class="{ 'is-draggable': allowDrag }"
      :title="allowDrag ? '按住拖动制作浮窗' : undefined"
    >
      <div
        v-if="allowDrag"
        class="overlay-drag-handle"
        title="按住拖动制作浮窗"
        @pointerdown="drag.pointerDown"
        @pointermove="drag.pointerMove"
        @pointerup="drag.pointerUp"
        @pointercancel="drag.pointerUp"
      />
      <div class="hb-left">
        <span v-if="allowDrag" class="hb-grip" aria-hidden="true"><i /><i /><i /></span>
      </div>
      <span class="hb-title">{{ headerTitle }}</span>
      <div class="hb-right">
        <span class="hb-status" :class="headerStatusClass">{{ headerStatusLabel }}</span>
        <button
          v-if="showHeaderClose"
          type="button"
          class="hb-close"
          aria-label="关闭制作浮窗"
          title="关闭"
          @pointerdown.stop
          @click.stop="$emit('close')"
        >×</button>
      </div>
    </header>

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
    <div class="bottom-ornament" aria-hidden="true"></div>

    <div class="craft-body">
      <OverlayFailureBanner
        :stop-reason="stopReason"
        :stop-error-code="stopErrorCode"
        :show-builtin-localization-hint="showBuiltinLocalizationHint"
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
        @open-localization="$emit('open-localization')"
        @close="$emit('close')"
      />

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
        <div class="poe-item-box" :class="itemBoxRarityClass">
          <div class="item-header" :class="itemBannerClass">
            <span :class="rarityClass">{{ itemInfo.displayName || itemInfo.name }}</span>
            <div v-if="itemSubheaderText" class="item-subheader">
              <span class="item-base">{{ itemSubheaderText }}</span>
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
                <span class="mod-text implicit-text">{{ itemInfo.displayImplicitMods?.[index] || mod }}</span>
              </div>
              <div class="mods-sep" aria-hidden="true"></div>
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
              <span class="mod-text" :class="{ 'fractured-text': mod.type === 'fractured' }">{{ mod.displayText || mod.text }}</span>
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
        </div>

        <div class="status-footer" :class="footerStateClass">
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
        <div v-if="isCompleted || isStopped" class="status-footer" :class="footerStateClass">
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
          <el-button type="danger" size="small" title="关闭" @click="$emit('close')">
            <el-icon><Close /></el-icon>
            <span>关闭</span>
          </el-button>
        </div>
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
import { computed } from 'vue'
import { Close } from '@element-plus/icons-vue'
import { electronApi } from '@/api/electron'
import { createOverlayDrag } from '@/utils/useOverlayDrag'
import { useOverlayInteractiveSync } from '../composables/useOverlayInteractiveSync.js'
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
  stopErrorCode: { type: String, default: '' },
  showBuiltinLocalizationHint: { type: Boolean, default: false },
  allowDrag: { type: Boolean, default: false },
  mapStats: { type: Object, default: null },
  batchProgress: { type: Object, default: null },
  emergencyStopShortcut: { type: String, default: 'Alt+3' }
})

defineEmits(['confirm', 'restart', 'retry', 'resume-batch', 'rescan', 'relocate', 'open-localization', 'toggle-operation-log', 'close'])

const drag = createOverlayDrag((message) => electronApi.window.moveOverlay(message))

const isMapMode = computed(() => (
  ['异界地图', '地图', '契约', '蓝图'].includes(props.itemInfo?.category) || props.mapStats !== null
))

const rollingTargetLabel = computed(() => (
  props.itemInfo?.rollingTarget === 'heist' || ['契约', '蓝图'].includes(props.itemInfo?.category)
    ? '契约蓝图'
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

const headerTitle = computed(() => {
  if (isMapMode.value) return rollingTargetLabel.value === '地图' ? '地图洗练' : `${rollingTargetLabel.value}洗练`
  if (props.batchProgress) return '批量制作'
  return '物品制作'
})

const headerStatusLabel = computed(() => {
  if (props.isCompleted) return '已完成'
  if (props.isStopped) return '已停止'
  return hasContent.value ? '运行中' : '待机'
})

const headerStatusClass = computed(() => ({
  done: props.isCompleted,
  err: props.isStopped && !props.isCompleted,
  idle: !props.isCompleted && !props.isStopped && !hasContent.value
}))

const footerStateClass = computed(() => ({
  done: props.isCompleted,
  stopped: props.isStopped && !props.isCompleted,
  running: !props.isCompleted && !props.isStopped
}))

const showHeaderClose = computed(() => props.isCompleted || props.isStopped || !hasContent.value)

const mapStats = computed(() => props.mapStats || props.itemInfo?.mapStats || null)

const itemSubheaderText = computed(() => {
  if (!props.itemInfo) return ''
  const base = props.itemInfo.displayBaseName || props.itemInfo.baseName || ''
  const level = props.itemInfo.level ? ` · 物等 ${props.itemInfo.level}` : ''
  if (!base && !level) return ''
  const title = props.itemInfo.displayName || props.itemInfo.name || ''
  if (base === title && !props.itemInfo.level) return ''
  return `${base}${level}`
})

const rarityClass = computed(() => {
  switch (props.itemInfo?.rarity) {
    case '普通': return 'rarity-normal'
    case '魔法': return 'rarity-magic'
    case '稀有': return 'rarity-rare'
    case '传奇': return 'rarity-unique'
    default: return ''
  }
})

const itemBoxRarityClass = computed(() => ({
  magic: props.itemInfo?.rarity === '魔法',
  unique: props.itemInfo?.rarity === '传奇',
  normal: props.itemInfo?.rarity === '普通'
}))

const itemBannerClass = computed(() => {
  if (props.itemInfo?.rarity === '魔法') return 'item-banner-magic'
  if (props.itemInfo?.rarity === '传奇') return 'item-banner-unique'
  if (props.itemInfo?.rarity === '普通') return 'item-banner-normal'
  return 'item-banner-rare'
})

const effectiveSettings = computed(() => normalizeOverlaySettings(props.settings))
const backgroundMedia = computed(() => overlayBackgroundMedia(effectiveSettings.value))
const { bgVideoRef, placeholderCloseRef } = useOverlayInteractiveSync({
  props,
  hasContent,
  backgroundMedia
})

function formatBackgroundPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return filePath
  const normalizedPath = filePath.replace(/\\/g, '/')
  if (/^(https?|exile-media):\/\//i.test(normalizedPath) || /^(data|blob):/i.test(normalizedPath)) return normalizedPath
  const bgMatch = normalizedPath.match(/(?:^|\/)backgrounds\/([^/?#]+)$/i)
  if (bgMatch) {
    try {
      return `exile-media://backgrounds/${encodeURIComponent(decodeURIComponent(bgMatch[1]))}`
    } catch {
      return `exile-media://backgrounds/${encodeURIComponent(bgMatch[1])}`
    }
  }
  if (/^file:\/\//i.test(normalizedPath)) return normalizedPath
  if (/^[A-Za-z]:/.test(normalizedPath)) return `file:///${normalizedPath}`
  if (normalizedPath.startsWith('/') && !normalizedPath.startsWith('//')) return `file://${normalizedPath}`
  return normalizedPath
}

const formattedBackgroundPath = computed(() => formatBackgroundPath(effectiveSettings.value.backgroundPath))

const backgroundStyle = computed(() => {
  const style = { filter: `blur(${effectiveSettings.value.blur}px)` }
  if (backgroundMedia.value === 'image') style.backgroundImage = `url("${formattedBackgroundPath.value}")`
  return style
})

const maskStyle = computed(() => ({
  background: backgroundMedia.value === 'none'
    ? `rgba(7, 8, 9, ${Math.max(0.88, effectiveSettings.value.maskOpacity)})`
    : `rgba(0, 0, 0, ${effectiveSettings.value.maskOpacity})`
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
.overlay-container {
  --overlay-space-1: 6px;
  --overlay-border: #846037;
  --overlay-shadow: 0 14px 36px rgba(0, 0, 0, 0.86), inset 0 0 0 1px rgba(255, 220, 132, 0.08);
  --overlay-radius-md: 0px;
  --overlay-radius-sm: 1px;
  --brand-color: #ffdc84;
  --success-color: #8be8b3;
  --danger-color: #f49b91;
  --text-primary: #e4d6b9;
  --text-regular: #cbb990;
  --text-secondary: #a69885;
  --border-base: #594127;

  position: relative; display: flex; flex-direction: column; width: 100%; height: 100%;
  padding-top: calc(24px + var(--overlay-space-1)); box-sizing: border-box;
  background: rgba(7, 8, 9, 0.95); border: 1px solid var(--overlay-border); box-shadow: var(--overlay-shadow);
  color: var(--text-primary); font-family: var(--font-ui); font-size: var(--overlay-font-size);
  overflow: hidden; user-select: none; z-index: 1;

  .background-layer { position: absolute; inset: 0; width: 100%; height: 100%; background-position: center; background-repeat: no-repeat; background-size: cover; z-index: -2; overflow: hidden; .bg-video { width: 100%; height: 100%; object-fit: cover; } }
  .mask-layer { position: absolute; inset: 0; width: 100%; height: 100%; z-index: -1; pointer-events: none; }
}
.overlay-container.has-drag-handle { padding-top: calc(24px + var(--overlay-space-1)); }

.craft-header-bar {
  position: absolute; top: 0; left: 0; right: 0; z-index: 100;
  display: grid; grid-template-columns: minmax(44px, 1fr) auto minmax(44px, 1fr); align-items: center;
  height: calc(24px + var(--overlay-space-1)); padding: 0 7px;
  background: linear-gradient(180deg, rgba(255, 220, 146, 0.08), rgba(0, 0, 0, 0.18)), url('../../priceCheck/art/group.png') center / 100% 100% no-repeat;
  border-bottom: 1px solid #6b4e2c;
  box-shadow: inset 0 1px 0 rgba(255, 226, 158, 0.26), inset 0 -1px 0 rgba(0, 0, 0, 0.72), 0 3px 10px rgba(0, 0, 0, 0.65);
  pointer-events: auto; touch-action: none; user-select: none; -webkit-app-region: no-drag;
  &::before, &::after { content: ''; position: absolute; top: 0; width: 7px; height: 7px; border-top: 2px solid #d6aa5e; pointer-events: none; }
  &::before { left: 0; border-left: 2px solid #d6aa5e; }
  &::after { right: 0; border-right: 2px solid #d6aa5e; }
  &.is-draggable { cursor: grab; }
  &.is-draggable:active { cursor: grabbing; }
}
.overlay-drag-handle { position: absolute; inset: 0; z-index: 1; cursor: grab; pointer-events: auto; touch-action: none; -webkit-app-region: no-drag; &:active { cursor: grabbing; } }
.hb-left { position: relative; z-index: 2; display: inline-flex; align-items: center; gap: 4px; pointer-events: none; }
.hb-grip { display: inline-flex; align-items: center; gap: 2.5px; padding: 4px 5px; border: 1px solid rgba(164, 124, 68, 0.5); background: rgba(10, 9, 8, 0.75); i { width: 2.5px; height: 2.5px; border-radius: 50%; background: #e8be74; display: block; } }
.hb-title { position: relative; z-index: 2; pointer-events: none; text-align: center; color: #ffe9b0; font-size: calc(13px * var(--overlay-font-scale, 1)); font-weight: 800; letter-spacing: 0.12em; text-shadow: 0 1px 3px #000; white-space: nowrap; }
.hb-right { position: relative; z-index: 2; display: inline-flex; align-items: center; justify-content: flex-end; gap: 4px; pointer-events: none; }
.hb-status { padding: 1px 5px; border: 1px solid rgba(255, 212, 126, 0.5); background: rgba(24, 18, 10, 0.82); color: #ffdc84; font-size: var(--overlay-font-size-2xs); font-weight: 700; line-height: 1.3; white-space: nowrap; &.done { border-color: rgba(139, 232, 179, 0.55); background: rgba(18, 42, 28, 0.85); color: var(--success-color); } &.err { border-color: rgba(244, 155, 145, 0.55); background: rgba(56, 18, 16, 0.88); color: var(--danger-color); } &.idle { border-color: rgba(166, 152, 133, 0.4); color: var(--text-secondary); } }
.hb-close { pointer-events: auto; width: 19px; height: 19px; display: grid; place-items: center; padding: 0; border: 0; background: transparent; border-image: url('../../priceCheck/art/amber.png') 0 42 fill / 0 8px stretch; color: #ffd9a0; font-size: 12px; font-weight: 700; line-height: 1; cursor: pointer; transition: filter 0.12s ease; &:hover { filter: brightness(1.38); } &:active { filter: brightness(0.92); } }

.bottom-ornament { position: absolute; left: 0; right: 0; bottom: var(--overlay-log-collapsed-height, 30px); height: 108px; pointer-events: none; z-index: 0; background: url('../../priceCheck/art/bottom-ornament.png') center bottom / 100% auto no-repeat; opacity: 0.72; -webkit-mask-image: linear-gradient(to top, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 0.8) 46%, rgba(0, 0, 0, 0.25) 78%, transparent 100%); mask-image: linear-gradient(to top, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 0.8) 46%, rgba(0, 0, 0, 0.25) 78%, transparent 100%); }
.craft-body { position: relative; z-index: 1; flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 6px; padding: 7px; box-sizing: border-box; overflow: hidden; }
.overlay-content { display: flex; flex: 1; min-height: 0; flex-direction: column; gap: 6px; padding-bottom: calc(var(--overlay-log-collapsed-height, 30px) + 4px); }
.operation-log-expanded :deep(.overlay-content), .operation-log-expanded .overlay-content { padding-bottom: calc(var(--overlay-log-expanded-height, 156px) + 8px); }

.poe-item-box { display: flex; flex: 0 1 auto; min-height: 0; flex-direction: column; border: 1px solid #75562d; background: rgba(8, 8, 9, 0.92); &.magic { border-color: #5c5cbb; } &.unique { border-color: #8c4d1f; } &.normal { border-color: #6b6b6b; } }
.item-header {
  display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; font-weight: 700; text-shadow: 1px 1px 2px #000;
  &.item-banner-rare { min-height: 42px; padding: 4px 22px; border-image: url('../../priceCheck/art/rare-double.png') 0 60 fill / 0 22px stretch; }
  &.item-banner-magic { min-height: 30px; padding: 4px 16px; border-image: url('../../priceCheck/art/magic.png') 0 33 fill / 0 14px stretch; .item-subheader { color: #c6ceff; } }
  &.item-banner-unique { min-height: 42px; padding: 4px 22px; border-image: url('../../priceCheck/art/unique-double.png') 0 60 fill / 0 22px stretch; }
  &.item-banner-normal { min-height: 30px; padding: 4px 16px; border-image: url('../../priceCheck/art/normal.png') 0 33 fill / 0 14px stretch; }
  .rarity-normal { color: #d8d8d8; } .rarity-magic { color: #8888ff; } .rarity-rare { color: #ffff77; } .rarity-unique { color: #af6025; }
  .item-subheader { font-size: var(--overlay-font-size-xs); color: #f1e39c; font-weight: 500; }
}

.mods-container { display: flex; flex: 0 1 auto; min-height: 0; flex-direction: column; gap: 3px; padding: 5px 6px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: #785736 #0c0c0c; }
.implicit-section { display: flex; flex-direction: column; gap: 2px; .implicit-heading { color: #c69bff; font-size: var(--overlay-font-size-2xs); font-weight: 700; } }
.mods-sep { height: 1px; margin: 3px 10px 1px; background: linear-gradient(90deg, transparent, #846037, transparent); }
.mod-line { display: flex; align-items: flex-start; gap: 5px; padding: 2px 5px; background: url('../../priceCheck/art/row.png') center / 100% 100% no-repeat; border: 1px solid #2b2319; line-height: var(--overlay-line-height); }
.matched-highlight { background: linear-gradient(90deg, rgba(114, 83, 35, 0.5), rgba(32, 52, 36, 0.45)), url('../../priceCheck/art/row.png') center / 100% 100% no-repeat; border-color: #b78d4a; .mod-text { color: #ffe89e; font-weight: 600; } }
.mod-tier { flex: none; font-family: var(--font-numeric); padding: 0 4px; border: 1px solid currentColor; font-size: var(--overlay-font-size-2xs); font-weight: 700; line-height: 1.4; &.prefix { background: rgba(29, 49, 69, 0.85); color: #8ec5ff; } &.suffix { background: rgba(66, 29, 34, 0.85); color: #f6a298; } &.fractured { background: rgba(67, 45, 22, 0.85); color: #f2d58a; } }
.fractured-badge { flex: none; padding: 0 4px; border: 1px solid rgba(242, 213, 138, 0.65); color: #f2d58a; font-size: var(--overlay-font-size-2xs); line-height: 1.4; }
.mod-text { flex: 1; color: #bababa; word-break: break-word; &.fractured-text { color: #d6be80; } &.implicit-text { color: #c69bff; } }
.mod-tags { flex: none; font-size: var(--overlay-font-size-2xs); color: var(--text-secondary); }

.status-footer {
  flex: none; display: flex; align-items: center; justify-content: center; padding: 4px 7px;
  border: 1px solid #594127; background: rgba(14, 12, 10, 0.92); text-align: center; font-weight: 700;
  &.done { border-color: rgba(139, 232, 179, 0.45); } &.stopped { border-color: #7c352f; }
  .match-success { color: var(--success-color); &::before { content: '✓ '; } }
  .match-stopped { color: var(--danger-color); }
  .match-pending { display: inline-flex; align-items: center; justify-content: center; gap: 6px; color: var(--brand-color); font-size: var(--overlay-font-size-small); font-weight: 700; }
}
.pulse-dot { width: 6px; height: 6px; flex: none; border-radius: 50%; background: var(--brand-color); box-shadow: 0 0 6px rgba(255, 220, 132, 0.85); animation: overlay-pulse 1.6s ease-in-out infinite; }
.overlay-kbd { display: inline-block; padding: 0 4px; margin: 0 1px; border: 1px solid #846037; background: #070708; color: #ffe89e; font-family: var(--font-numeric); font-size: var(--overlay-font-size-2xs); font-weight: 700; line-height: 1.4; }
@keyframes overlay-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.4; transform: scale(0.82); } }

.completion-actions, .placeholder-actions {
  display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 7px; max-width: 100%; box-sizing: border-box; margin-top: 2px; pointer-events: auto;
  :deep(.el-button) {
    margin-left: 0; max-width: 100%; min-height: 27px; padding: 3px 13px; border: 0 solid transparent; border-width: 0; border-radius: 0; background: transparent !important;
    border-image: url('../../priceCheck/art/amber.png') 0 42 fill / 0 12px stretch !important; color: #ffca80 !important; font-weight: 700; text-shadow: 1px 1px #000; transition: filter 0.12s ease;
    &:hover:not(:disabled) { background: transparent !important; color: #ffe9ad !important; filter: brightness(1.36); }
    &:active:not(:disabled) { filter: brightness(0.92); }
    &.el-button--primary, &.el-button--success { color: #ffe9ad !important; filter: brightness(1.16); &:hover:not(:disabled) { filter: brightness(1.42); } }
    &.el-button--danger { color: #ffd4c4 !important; filter: hue-rotate(-14deg) saturate(1.32) brightness(0.96); &:hover:not(:disabled) { filter: hue-rotate(-14deg) saturate(1.38) brightness(1.25); } }
  }
}
.overlay-placeholder { display: flex; flex: 1; min-height: 0; flex-direction: column; justify-content: center; align-items: center; gap: 10px; color: var(--text-secondary); padding-bottom: calc(var(--overlay-log-collapsed-height, 30px) + 8px); pointer-events: auto; }
</style>
