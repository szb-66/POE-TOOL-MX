<template>
  <main class="recognition-feedback" :class="[snapshot.kind, snapshot.status]" aria-live="polite">
    <template v-if="snapshot.kind === 'running'">
      <div class="status-row">
        <span class="spinner" aria-hidden="true"></span>
        <strong>{{ stageLabel }}</strong>
        <span v-if="hasProgress" class="progress-count">{{ current }}/{{ total }}</span>
      </div>
      <div v-if="hasProgress" class="progress-track" aria-hidden="true">
        <span :style="{ width: `${progressPercent}%` }"></span>
      </div>
      <p>{{ helperText }}</p>
    </template>
    <template v-else>
      <span class="result-icon" aria-hidden="true">{{ resultIcon }}</span>
      <div class="result-copy">
        <strong>{{ resultTitle }}</strong>
        <p>{{ snapshot.message }}</p>
      </div>
    </template>
  </main>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { electronApi } from '../../api/electron.js'

const snapshot = ref({ kind: 'running', stage: 'shape', current: 0, total: 0, status: '' })
const stageLabels = Object.freeze({
  shape: '正在识别碎片形状',
  copy: '正在读取碎片词缀',
  border: '正在识别边缘词缀',
  starting: '正在加载识别组件',
  grid: '正在扫描市集格子'
})
const resultTitles = Object.freeze({
  success: '识别完成',
  partial: '识别部分完成',
  failure: '识别失败',
  stopped: '识别已停止'
})
const resultIcons = Object.freeze({ success: '✓', partial: '!', failure: '×', stopped: '■' })
const current = computed(() => Math.max(0, Number(snapshot.value.current || 0)))
const total = computed(() => Math.max(0, Number(snapshot.value.total || 0)))
const hasProgress = computed(() => total.value > 0)
const progressPercent = computed(() => Math.min(100, Math.round(current.value / Math.max(1, total.value) * 100)))
const isFaustus = computed(() => snapshot.value.scope === 'faustus')
const stageLabel = computed(() => snapshot.value.label || stageLabels[snapshot.value.stage] || '正在识别')
const helperText = computed(() => snapshot.value.detail || (isFaustus.value ? '正在游戏内执行，请勿操作鼠标和键盘' : '识别进行中，请勿移动鼠标'))
const resultTitle = computed(() => isFaustus.value
  ? (snapshot.value.status === 'success' ? '价格识别完成' : '价格识别失败')
  : (resultTitles[snapshot.value.status] || '识别结束'))
const resultIcon = computed(() => resultIcons[snapshot.value.status] || '•')
let removeListener = null

onMounted(() => {
  removeListener = electronApi.puzzle.onRecognitionFeedbackUpdated(data => {
    snapshot.value = { ...snapshot.value, ...data }
  })
})
onUnmounted(() => removeListener?.())
</script>

<style scoped lang="less">
.recognition-feedback {
  position: fixed;
  inset: 0;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 10px 14px;
  overflow: hidden;
  color: #e4d6b9;
  border: 1px solid #846037;
  border-radius: 0;
  background:
    linear-gradient(90deg, rgba(22, 17, 12, 0.95) 0%, rgba(9, 9, 10, 0.94) 100%),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.78), inset 0 0 0 1px rgba(255, 220, 132, 0.08);
  font-family: "Microsoft YaHei UI", "Segoe UI", sans-serif;
}

.running {
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: stretch;
  gap: 6px;
}

.status-row {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 13.5px;

  strong {
    color: #ffdc84;
    font-weight: 700;
    text-shadow: 0 1px 2px #000;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
}

.progress-count {
  margin-left: auto;
  color: #ffdc84;
  font-family: var(--font-numeric, "Cascadia Mono", "Consolas", monospace);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.progress-track {
  height: 5px;
  overflow: hidden;
  border-radius: 0;
  border: 1px solid #51402c;
  background: #1a1714;
}

.progress-track span {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, #9a6c2f, #ffdc84);
  transition: width 0.18s ease-out;
}

.recognition-feedback p {
  margin: 0;
  color: #a69885;
  font-size: 11.5px;
  line-height: 1.35;
}

.spinner {
  flex: none;
  width: 15px;
  height: 15px;
  box-sizing: border-box;
  border: 2px solid rgba(255, 220, 132, 0.25);
  border-top-color: #ffdc84;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

.result-icon {
  display: grid;
  place-items: center;
  flex: 0 0 36px;
  width: 36px;
  height: 36px;
  border-radius: 0;
  font-size: 15px;
  font-weight: 800;
  color: #ffdc84;
  background: url('../../assets/images/poe-native/banner-crest-frame.png') center / contain no-repeat;
  text-shadow: 0 1px 2px #000;
}

.result-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.result-copy strong {
  font-size: 13.5px;
  color: #ffe581;
  text-shadow: 0 1px 2px #000;
}

.result-copy p {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.success {
  border-color: #5ea878;
  background:
    linear-gradient(90deg, rgba(16, 30, 21, 0.95) 0%, rgba(9, 13, 11, 0.94) 100%),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  .result-icon { color: #8be8b3; }
  .result-copy strong { color: #c7f7d8; }
}

.partial {
  border-color: #b57e32;
  background:
    linear-gradient(90deg, rgba(34, 24, 12, 0.95) 0%, rgba(14, 11, 9, 0.94) 100%),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  .result-icon { color: #ffdc84; }
  .result-copy strong { color: #ffe8b3; }
}

.failure {
  border-color: #a63d3d;
  background:
    linear-gradient(90deg, rgba(40, 14, 16, 0.95) 0%, rgba(15, 9, 10, 0.94) 100%),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  .result-icon { color: #ff8e88; }
  .result-copy strong { color: #ffc2bd; }
}

.stopped {
  border-color: #846037;
  .result-icon { color: #cbb990; }
  .result-copy strong { color: #e4d6b9; }
}

@keyframes spin {
  to { transform: rotate(360deg); }
}
</style>
