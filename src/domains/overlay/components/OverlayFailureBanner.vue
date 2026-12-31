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
        {{ failureDetail?.configurationIssueId === 'inventory.grid'
          ? '重新定位背包网格'
          : failureDetail?.configurationIssueId === 'stash-tab.currency'
            ? '检查仓库页设置'
            : '重新定位' }}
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
  flex: none;
  box-sizing: border-box;
  max-width: 100%;
  padding: 8px;
  border: 1px solid #9e3d34;
  background: linear-gradient(180deg, rgba(64, 21, 18, 0.92), rgba(24, 11, 10, 0.95));
  box-shadow: var(--overlay-shadow);
  color: #f2ded8;
  pointer-events: none;

  .failure-title {
    margin-bottom: 4px;
    color: #ffaaa0;
    font-weight: 700;
  }

  .failure-message {
    line-height: 1.4;
    word-break: break-word;
  }

  .failure-detail {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 10px;
    margin-top: 5px;
    color: #f4c675;
    font-family: var(--font-numeric);
    font-size: var(--overlay-font-size-xs);
    word-break: break-word;
  }

  .failure-hint {
    margin-top: 4px;
    color: #a69885;
    font-size: var(--overlay-font-size-xs);
    line-height: 1.4;
    word-break: break-word;
  }

  .failure-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    box-sizing: border-box;
    margin-top: 6px;
    pointer-events: auto;

    :deep(.el-button) {
      margin-left: 0;
      max-width: 100%;
      min-height: 24px;
      padding: 2px 10px;
      border: 0 solid transparent;
      border-width: 0;
      border-radius: 0;
      background: transparent !important;
      border-image: url('../../priceCheck/art/amber.png') 0 42 fill / 0 10px stretch !important;
      color: #ffca80 !important;
      font-size: var(--overlay-font-size-xs);
      font-weight: 700;
      text-shadow: 1px 1px #000;
      transition: filter 0.12s ease;

      &:hover:not(:disabled) {
        background: transparent !important;
        color: #ffe9ad !important;
        filter: brightness(1.36);
      }
      &:active:not(:disabled) { filter: brightness(0.92); }
      &.el-button--primary {
        color: #ffe9ad !important;
        filter: brightness(1.18);
        &:hover:not(:disabled) { filter: brightness(1.42); }
      }
      &.el-button--danger {
        color: #ffd4c4 !important;
        filter: hue-rotate(-14deg) saturate(1.32) brightness(0.96);
        &:hover:not(:disabled) { filter: hue-rotate(-14deg) saturate(1.38) brightness(1.25); }
      }
    }
  }
}
</style>
