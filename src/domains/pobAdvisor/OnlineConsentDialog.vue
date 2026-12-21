<template>
  <el-dialog
    :model-value="store.consentDialogVisible"
    :title="ONLINE_DATA_SCOPE_NOTICE.title"
    width="560px"
    :close-on-click-modal="false"
    :close-on-press-escape="true"
    append-to-body
    class="online-consent-dialog"
    @close="onCancel"
  >
    <div class="consent-body">
      <el-alert
        type="info"
        :closable="false"
        show-icon
        :title="ONLINE_DATA_SCOPE_NOTICE.summary"
        class="consent-summary"
      />

      <div class="scope-card scope-card--upload">
        <div class="scope-head">
          <el-icon><Upload /></el-icon>
          <span>仅上传以下去标识计算数据</span>
        </div>
        <ul>
          <li v-for="item in ONLINE_DATA_SCOPE_NOTICE.uploadedItems" :key="item">{{ item }}</li>
        </ul>
      </div>

      <div class="scope-card scope-card--never">
        <div class="scope-head">
          <el-icon><Lock /></el-icon>
          <span>严禁上传（始终保留在本地客户端）</span>
        </div>
        <ul>
          <li v-for="item in ONLINE_DATA_SCOPE_NOTICE.neverUploadedItems" :key="item">{{ item }}</li>
        </ul>
      </div>

      <p class="retention-note">{{ ONLINE_DATA_SCOPE_NOTICE.retentionNote }}</p>
    </div>

    <template #footer>
      <div class="consent-footer">
        <el-button :disabled="confirming" @click="onCancel">暂不开启</el-button>
        <el-button type="primary" :loading="confirming" @click="onConfirm">
          我已知晓数据范围，确认开启在线计算
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref } from 'vue'
import { Lock, Upload } from '@element-plus/icons-vue'
import { ONLINE_DATA_SCOPE_NOTICE } from '../../../shared/pobAdvisor.js'
import { usePobAdvisorStore } from './advisorStore.js'

const store = usePobAdvisorStore()
const confirming = ref(false)

async function onConfirm() {
  if (confirming.value) return
  confirming.value = true
  try {
    await store.confirmOnlineConsent()
  } finally {
    confirming.value = false
  }
}

function onCancel() {
  if (confirming.value) return
  store.cancelOnlineConsent()
}
</script>

<style scoped lang="less">
.consent-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.consent-summary {
  margin-bottom: 2px;
}
.scope-card {
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));

  .scope-head {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    font-weight: 600;
    margin-bottom: 8px;
  }

  ul {
    margin: 0;
    padding-left: 18px;
    font-size: 12.5px;
    line-height: 1.65;
    color: var(--text-regular);
  }

  &--upload {
    border-color: color-mix(in srgb, var(--el-color-primary) 35%, var(--border-base));
    .scope-head { color: var(--el-color-primary); }
  }

  &--never {
    border-color: color-mix(in srgb, var(--success-color, var(--el-color-success)) 40%, var(--border-base));
    .scope-head { color: var(--success-color, var(--el-color-success)); }
  }
}
.retention-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary);
}
.consent-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}
</style>
