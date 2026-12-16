<template>
  <el-dialog
    v-model="visible"
    width="min(610px, 92vw)"
    align-center
    append-to-body
    :close-on-click-modal="false"
    class="elevation-blocked-dialog"
    @closed="handleClosed"
  >
    <template #header>
      <div class="blocked-header">
        <span class="blocked-header-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 3L4.5 6.2V11.8C4.5 16.5 7.7 20.3 12 21.5C16.3 20.3 19.5 16.5 19.5 11.8V6.2L12 3Z" />
            <path d="M12 8.5V12.8" />
            <circle cx="12" cy="16" r="0.6" fill="currentColor" stroke="none" />
          </svg>
        </span>
        <div class="blocked-header-text">
          <h3 class="blocked-title">{{ ELEVATION_BLOCKED_DIALOG_TITLE }}</h3>
          <p class="blocked-subtitle">高权限游戏交互受阻 · 请按以下方式处理</p>
        </div>
      </div>
    </template>

    <div class="blocked-body">
      <p class="blocked-lead">
        当前《流放之路》正在以管理员权限运行，流放助手在请求交互权限时被系统安全软件阻断。
        <template v-if="detectedAvSummary">
          检测到当前系统运行有
          <strong class="av-highlight">{{ detectedAvSummary }}</strong>，请按下方任一方式处理后再试。
        </template>
        <template v-else>
          请按下方任一方式处理后再重新触发操作。
        </template>
      </p>

      <div v-if="isFileMissing" class="quarantine-alert" role="alert">
        <el-icon class="quarantine-alert-icon"><Warning /></el-icon>
        <div class="quarantine-alert-content">
          <div class="quarantine-alert-title">检测到内置组件文件缺失，可能已被安全软件隔离</div>
          <p class="quarantine-alert-desc">
            请先前往安全软件的「隔离区 / 恢复区」恢复被隔离的文件，或重新覆盖安装流放助手后再添加白名单。
          </p>
          <code v-if="state.missingPath" class="quarantine-missing-path">{{ state.missingPath }}</code>
        </div>
      </div>

      <div class="solution-list" aria-label="解决方法">
        <section class="solution-card is-recommended">
          <div class="solution-card-head">
            <span class="solution-index">1</span>
            <h4 class="solution-title">方法一：尝试以管理员权限运行流放助手</h4>
            <span class="solution-badge">推荐</span>
          </div>
          <p class="solution-desc">
            完全退出流放助手后，右键桌面或开始菜单中的「流放助手」图标，选择
            <strong>「以管理员身份运行」</strong>。主程序直接以管理员身份启动后将全程走本地直连，无需再跨进程请求权限。
          </p>
        </section>

        <section class="solution-card">
          <div class="solution-card-head">
            <span class="solution-index">2</span>
            <h4 class="solution-title">方法二：在安全软件中放行并将软件目录加入白名单</h4>
          </div>
          <p class="solution-desc">
            打开安全软件的「拦截记录 / 防护日志 / 隔离区」允许本次操作（若核心文件被隔离请先恢复），并将下方流放助手所在目录添加至信任区（白名单）。
          </p>
        </section>
      </div>

      <div class="directory-card">
        <div class="directory-card-head">
          <span class="directory-label">
            <el-icon><FolderOpened /></el-icon>
            <span>流放助手所在目录</span>
          </span>
          <el-button
            size="small"
            type="primary"
            plain
            class="copy-path-btn"
            :disabled="!state.appDirectory"
            @click="handleCopyPath"
          >
            <el-icon class="btn-icon">
              <Check v-if="copied" />
              <CopyDocument v-else />
            </el-icon>
            <span>{{ copied ? '已复制路径' : '复制目录路径' }}</span>
          </el-button>
        </div>
        <div class="directory-path-box" :title="state.appDirectory || '未获取到目录路径'">
          <code>{{ state.appDirectory || '未获取到流放助手目录路径' }}</code>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="blocked-footer">
        <el-button type="primary" @click="closeDialog">我知道了</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Check, CopyDocument, FolderOpened, Warning } from '@element-plus/icons-vue'
import { electronApi } from '@/api/electron'
import {
  ELEVATION_BLOCKED_DIALOG_TITLE,
  copyAppDirectoryPath,
  formatDetectedAvSummary,
  normalizeElevationBlockedPayload
} from './elevationBlockedModel.js'

const visible = ref(false)
const copied = ref(false)
const state = ref(normalizeElevationBlockedPayload())
let copiedResetTimer = null
let disposeIpcListener = null

const detectedAvSummary = computed(() => formatDetectedAvSummary(state.value.detectedAvNames))
const isFileMissing = computed(() => state.value.reason === 'FILE_MISSING')

function openDialog(payload) {
  state.value = normalizeElevationBlockedPayload(payload)
  copied.value = false
  if (copiedResetTimer) {
    clearTimeout(copiedResetTimer)
    copiedResetTimer = null
  }
  visible.value = true
}

function closeDialog() {
  visible.value = false
}

function handleClosed() {
  copied.value = false
  if (copiedResetTimer) {
    clearTimeout(copiedResetTimer)
    copiedResetTimer = null
  }
}

async function handleCopyPath() {
  const result = await copyAppDirectoryPath(
    state.value.appDirectory,
    text => electronApi.clipboard.writeText(text)
  )
  if (!result.success) {
    ElMessage.error(result.error || '复制目录路径失败')
    return
  }
  copied.value = true
  ElMessage.success('已复制流放助手目录路径')
  if (copiedResetTimer) clearTimeout(copiedResetTimer)
  copiedResetTimer = setTimeout(() => {
    copied.value = false
    copiedResetTimer = null
  }, 2200)
}

function handleCustomBlockedEvent(event) {
  openDialog(event?.detail || {})
}

onMounted(() => {
  disposeIpcListener = electronApi.system.onElevationBlocked?.(openDialog) || null
  window.addEventListener('exile-elevation-blocked', handleCustomBlockedEvent)
})

onUnmounted(() => {
  disposeIpcListener?.()
  disposeIpcListener = null
  window.removeEventListener('exile-elevation-blocked', handleCustomBlockedEvent)
  if (copiedResetTimer) {
    clearTimeout(copiedResetTimer)
    copiedResetTimer = null
  }
})
</script>

<style scoped lang="less">
.blocked-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-right: 24px;
}

.blocked-header-icon {
  width: 38px;
  height: 38px;
  border-radius: 9px;
  border: 1px solid color-mix(in srgb, var(--warning-color) 42%, var(--border-base));
  background: color-mix(in srgb, var(--warning-color) 14%, var(--surface-2, var(--bg-secondary)));
  color: var(--warning-color);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;

  svg {
    width: 21px;
    height: 21px;
  }
}

.blocked-header-text {
  min-width: 0;
}

.blocked-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
}

.blocked-subtitle {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.4;
}

.blocked-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.blocked-lead {
  margin: 0;
  font-size: 13px;
  line-height: 1.65;
  color: var(--text-regular);
}

.av-highlight {
  color: var(--warning-color);
  font-weight: 600;
}

.quarantine-alert {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--border-radius-md);
  border: 1px solid color-mix(in srgb, var(--danger-color) 48%, var(--border-base));
  background: color-mix(in srgb, var(--danger-color) 10%, var(--surface-2, var(--bg-secondary)));
}

.quarantine-alert-icon {
  margin-top: 2px;
  font-size: 16px;
  color: var(--danger-color);
  flex: 0 0 auto;
}

.quarantine-alert-content {
  min-width: 0;
  flex: 1 1 auto;
}

.quarantine-alert-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.4;
}

.quarantine-alert-desc {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-regular);
}

.quarantine-missing-path {
  display: block;
  margin-top: 6px;
  padding: 6px 8px;
  border-radius: var(--border-radius-sm);
  border: 1px solid color-mix(in srgb, var(--danger-color) 32%, var(--border-base));
  background: var(--surface-1, var(--bg-primary));
  font-family: var(--font-numeric, Consolas, monospace);
  font-size: 11px;
  color: var(--text-secondary);
  word-break: break-all;
}

.solution-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.solution-card {
  padding: 13px 14px;
  border-radius: var(--border-radius-md);
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));

  &.is-recommended {
    border-color: color-mix(in srgb, var(--brand-color) 45%, var(--border-base));
    background: color-mix(in srgb, var(--brand-color) 8%, var(--surface-2, var(--bg-secondary)));
  }
}

.solution-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.solution-index {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--brand-color) 18%, var(--surface-1, var(--bg-primary)));
  border: 1px solid color-mix(in srgb, var(--brand-color) 42%, var(--border-base));
  color: var(--brand-color);
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
}

.solution-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.4;
}

.solution-badge {
  margin-left: auto;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid color-mix(in srgb, var(--brand-color) 48%, transparent);
  background: color-mix(in srgb, var(--brand-color) 14%, transparent);
  color: var(--brand-color);
  flex: 0 0 auto;
}

.solution-desc {
  margin: 0 0 0 28px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-regular);

  strong {
    color: var(--text-primary);
    font-weight: 600;
  }
}

.directory-card {
  padding: 12px 14px;
  border-radius: var(--border-radius-md);
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
}

.directory-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}

.directory-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.copy-path-btn {
  flex: 0 0 auto;
}

.btn-icon {
  margin-right: 4px;
}

.directory-path-box {
  padding: 9px 11px;
  border-radius: var(--border-radius-sm);
  border: 1px solid var(--border-lighter, var(--border-base));
  background: var(--surface-2, var(--bg-secondary));
  user-select: all;

  code {
    display: block;
    font-family: var(--font-numeric, Consolas, monospace);
    font-size: 12px;
    line-height: 1.5;
    color: var(--text-primary);
    word-break: break-all;
  }
}

.blocked-footer {
  display: flex;
  justify-content: flex-end;
}
</style>
