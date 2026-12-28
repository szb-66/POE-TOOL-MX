<template>
  <div class="loading-feedback-poe-stage">
    <ContextLoadingFeedback target="game" />
  </div>
</template>

<script setup>
import { onMounted, onUnmounted } from 'vue'
import ContextLoadingFeedback from '../../components/common/ContextLoadingFeedback.vue'

const OVERLAY_ROOT_CLASS = 'loading-feedback-overlay-root'

onMounted(() => {
  if (typeof document !== 'undefined') document.documentElement.classList.add(OVERLAY_ROOT_CLASS)
})

onUnmounted(() => {
  if (typeof document !== 'undefined') document.documentElement.classList.remove(OVERLAY_ROOT_CLASS)
})
</script>

<style>
html.loading-feedback-overlay-root,
html.loading-feedback-overlay-root body,
html.loading-feedback-overlay-root #app {
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  overflow: hidden;
  background: transparent !important;
}
</style>

<style scoped lang="less">
.loading-feedback-poe-stage {
  position: fixed;
  inset: 0;
  pointer-events: none;
  background: transparent;
}

.loading-feedback-poe-stage :deep(.context-loading-feedback) {
  top: 0 !important;
  left: 50%;
  min-width: 280px;
  max-width: calc(100vw - 8px);
  padding: 10px 14px;
  color: #e4d6b9;
  border: 1px solid #846037;
  border-radius: 0;
  background:
    linear-gradient(90deg, rgba(22, 17, 12, 0.95) 0%, rgba(9, 9, 10, 0.94) 100%),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.78), inset 0 0 0 1px rgba(255, 220, 132, 0.08);
  font-family: "Microsoft YaHei UI", "Segoe UI", sans-serif;
}

.loading-feedback-poe-stage :deep(.context-loading-feedback strong) {
  color: #e4d6b9;
  font-size: 12.5px;
  text-shadow: 0 1px 2px #000;
}

.loading-feedback-poe-stage :deep(.context-loading-feedback small) {
  color: #a69885;
  font-size: 11.5px;
}

.loading-feedback-poe-stage :deep(.context-loading-spinner) {
  flex: 0 0 15px;
  width: 15px;
  height: 15px;
  border: 2px solid rgba(255, 220, 132, 0.25);
  border-top-color: #ffdc84;
}

.loading-feedback-poe-stage :deep(.context-loading-progress) {
  color: #ffdc84;
  font-family: var(--font-numeric, "Cascadia Mono", "Consolas", monospace);
  font-size: 12px;
}
</style>
