<template>
  <div v-if="stopReason" class="failure-reason" role="alert">
    <div class="failure-title">制作已停止</div>
    <div class="failure-message">{{ stopReason }}</div>
    <div v-if="showFailureDetail" class="failure-detail">
      <span>预期：{{ failureDetail.expected }}</span>
      <span>实际：{{ failureDetail.actual || '未检测到物品' }}</span>
    </div>
    <div v-if="isCurrencyIssue" class="failure-hint">
      {{ currencyHintText }}
    </div>
    <div v-if="isStopped" class="failure-actions">
      <el-button v-if="canRelocate" type="warning" size="small" :disabled="isRestarting" @click="$emit('relocate')">
        {{ failureDetail?.configurationIssueId === 'inventory.grid' ? '重新定位背包网格' : '重新定位' }}
      </el-button>
      <el-button v-if="canRetry" type="primary" size="small" :loading="isRestarting" @click="$emit('retry')">
        重试
      </el-button>
      <el-button v-if="canResumeBatch" type="primary" size="small" :loading="isRestarting" @click="$emit('resume-batch')">
        继续批量制作
      </el-button>
      <el-button v-if="canRescan && !canRetry" size="small" :disabled="isRestarting" @click="$emit('rescan')">
        返回重新扫描
      </el-button>
      <el-button type="danger" size="small" :disabled="isRestarting" @click="$emit('close')">
        关闭
      </el-button>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  stopReason: { type: String, default: '' },
  failureDetail: { type: Object, default: null },
  isStopped: { type: Boolean, default: false },
  isRestarting: { type: Boolean, default: false },
  canRelocate: { type: Boolean, default: false },
  canRetry: { type: Boolean, default: false },
  canResumeBatch: { type: Boolean, default: false },
  canRescan: { type: Boolean, default: false }
})

defineEmits(['relocate', 'retry', 'resume-batch', 'rescan', 'close'])

const isCurrencyIssue = computed(() => String(props.failureDetail?.configurationIssueId || '').startsWith('currency.'))
const showFailureDetail = computed(() => {
  const expected = String(props.failureDetail?.expected || '').trim()
  if (!expected) return false
  const reason = String(props.stopReason || '')
  if (!reason) return true
  const actual = String(props.failureDetail?.actual || '').trim()
  const mentionsExpected = reason.includes(expected)
  const mentionsActual = actual && actual !== '未检测到物品'
    ? reason.includes(actual)
    : /没有可复制物品|未检测到物品|无法复制/.test(reason)
  return !(mentionsExpected && mentionsActual)
})
const currencyHintText = computed(() => (
  String(props.stopReason || '').includes('仓库页')
    ? '若已在通货仓库页，点击下方「重新定位」更新该通货坐标'
    : '请确认游戏已切到通货仓库页，或点击下方「重新定位」更新该通货坐标'
))
</script>

<style lang="less" scoped>
.failure-reason {
  position: relative;
  z-index: 95;
  box-sizing: border-box;
  max-width: 100%;
  margin: 18px 0 var(--overlay-space-3);
  padding: var(--overlay-space-3);
  border: 1px solid var(--danger-color);
  border-radius: var(--overlay-radius-md);
  background: color-mix(in srgb, var(--danger-color) 28%, var(--surface-1));
  box-shadow: var(--overlay-shadow);
  color: color-mix(in srgb, var(--danger-color) 20%, var(--text-primary));
  pointer-events: none;

  .failure-title {
    margin-bottom: 4px;
    color: color-mix(in srgb, var(--danger-color) 76%, var(--text-primary));
    font-weight: 700;
  }

  .failure-message {
    line-height: 1.4;
    word-break: break-word;
  }

  .failure-detail {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    margin-top: 6px;
    color: color-mix(in srgb, var(--warning-color) 72%, var(--text-primary));
    font-family: var(--font-numeric);
    font-size: var(--overlay-font-size-small);
    word-break: break-word;
  }

  .failure-hint {
    margin-top: 4px;
    color: var(--text-regular);
    font-size: var(--overlay-font-size-small);
    line-height: 1.4;
    word-break: break-word;
  }

  .failure-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    align-items: center;
    gap: var(--overlay-space-2);
    max-width: 100%;
    box-sizing: border-box;
    margin-top: var(--overlay-space-2);
    pointer-events: auto;

    :deep(.el-button) {
      margin-left: 0;
      max-width: 100%;
      padding: 5px 10px;
    }
  }
}
</style>
