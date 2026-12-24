<template>
  <section class="operation-log" :class="{ expanded }" aria-label="操作日志">
    <button
      type="button"
      class="operation-log-header"
      :aria-expanded="expanded"
      @click="$emit('toggle')"
    >
      <span>操作日志</span>
      <span class="operation-log-count">{{ expanded ? '收起' : '展开' }} · {{ logs.length }}/100</span>
    </button>
    <div v-if="expanded" ref="operationLogList" class="operation-log-list">
      <div v-if="logs.length === 0" class="operation-log-empty">等待操作记录...</div>
      <div
        v-for="(log, index) in logs"
        :key="`${log.sessionId}-${log.timestamp}-${index}`"
        class="operation-log-line"
        :class="`operation-${log.outcome}`"
      >
        <span class="operation-log-time">{{ formatOperationTime(log.timestamp) }}</span>
        <span class="operation-log-phase">{{ operationPhaseLabel(log.phase) }}</span>
        <span class="operation-log-summary">{{ log.summary || log.action }}</span>
        <span v-if="log.code" class="operation-log-code">{{ log.code }}</span>
      </div>
    </div>
  </section>
</template>

<script setup>
import { nextTick, ref, watch } from 'vue'

const props = defineProps({
  logs: { type: Array, default: () => [] },
  expanded: { type: Boolean, default: false }
})

defineEmits(['toggle'])

const operationLogList = ref(null)
const operationPhaseLabels = {
  session: '会话',
  input: '输入',
  snapshot: '读取',
  transition: '确认',
  publication: '发布'
}

function operationPhaseLabel(phase) {
  return operationPhaseLabels[phase] || phase || '操作'
}

function formatOperationTime(timestamp) {
  const parsed = new Date(timestamp)
  if (Number.isNaN(parsed.getTime())) return '--:--:--'
  return parsed.toLocaleTimeString('zh-CN', { hour12: false })
}

watch(() => props.logs.length, async () => {
  await nextTick()
  const list = operationLogList.value
  if (list) list.scrollTop = list.scrollHeight
})
</script>

<style lang="less" scoped>
.operation-log {
  position: absolute;
  bottom: 0;
  left: 0;
  width: 100%;
  height: var(--overlay-log-collapsed-height, 30px);
  padding: 4px 8px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  pointer-events: auto;
  background: rgba(4, 6, 8, 0.92);
  border-top: 1px solid rgba(221, 184, 92, 0.45);
  z-index: 90;

  &.expanded {
    height: var(--overlay-log-expanded-height, 156px);
    padding-top: 6px;
  }
}

.operation-log-header {
  display: flex;
  width: 100%;
  border: 0;
  padding: 0 0 4px;
  justify-content: space-between;
  align-items: center;
  background: transparent;
  color: #e7cf8e;
  font-size: var(--overlay-font-size-xs);
  font-weight: 700;
  cursor: pointer;
  pointer-events: auto;
}

.operation-log-count {
  color: #999;
  font-weight: 400;
}

.operation-log-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
}

.operation-log-line {
  display: grid;
  grid-template-columns: minmax(4.8em, auto) minmax(2.8em, auto) minmax(0, 1fr) auto;
  gap: 4px;
  align-items: baseline;
  font-size: var(--overlay-font-size-2xs);
  color: #aaaaaa;
  text-shadow: 1px 1px 1px #000;
  line-height: var(--overlay-line-height-relaxed);
}

.operation-log-time,
.operation-log-phase,
.operation-log-code {
  white-space: nowrap;
}

.operation-log-summary {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.operation-log-code,
.operation-failed {
  color: #e56b6b;
}

.operation-confirmed,
.operation-success {
  color: #8fcf75;
}

.operation-log-empty {
  color: #777;
  font-size: var(--overlay-font-size-2xs);
  padding-top: 6px;
}
</style>
