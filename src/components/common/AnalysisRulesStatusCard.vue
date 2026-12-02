<template>
  <div v-if="compact" class="analysis-rules-compact">
    <div class="analysis-rules-compact__main">
      <div class="analysis-rules-compact__meta">
        <span class="analysis-rules-compact__label">分析规则</span>
        <el-tag size="small" :type="isCloud ? 'success' : 'info'" effect="plain">
          {{ sourceTagText }}
        </el-tag>
        <el-tooltip
          v-if="isFallback"
          :content="fallbackMessage"
          placement="top"
        >
          <el-tag size="small" type="warning" effect="plain">已熔断回退</el-tag>
        </el-tooltip>
        <strong class="analysis-rules-compact__version">{{ versionText }}</strong>
        <span v-if="status.gameVersion" class="analysis-rules-compact__sub">
          PoE {{ status.gameVersion }}
        </span>
        <span class="analysis-rules-compact__sub">
          · {{ compactStatusHint }}
        </span>
      </div>
      <div class="analysis-rules-compact__actions">
        <el-button
          size="small"
          plain
          :icon="Refresh"
          :loading="checking"
          :disabled="busy || !available"
          @click="handleCheckUpdate"
        >检查规则更新</el-button>
        <el-button
          v-if="isCloud"
          size="small"
          plain
          type="warning"
          :loading="resetting"
          :disabled="busy || !available"
          @click="handleResetBuiltin"
        >切回内置规则</el-button>
        <el-button
          v-else-if="isFallback"
          size="small"
          plain
          type="warning"
          :loading="resetting || checking"
          :disabled="busy || !available"
          @click="handleRecoverFallback"
        >解除熔断并重试</el-button>
      </div>
    </div>
    <p v-if="status.notes" class="analysis-rules-compact__notes" :title="status.notes">
      更新说明：{{ status.notes }}
    </p>
    <el-alert
      v-if="status.fallbackReason"
      class="analysis-rules-compact__alert"
      type="warning"
      :title="fallbackMessage"
      :closable="false"
      show-icon
    />
    <el-alert
      v-if="visibleLastError"
      class="analysis-rules-compact__alert"
      type="error"
      :title="visibleLastError"
      :closable="false"
      show-icon
    />
  </div>

  <el-card v-else class="section-card analysis-rules-card">
    <el-form label-width="120px" label-position="left">
      <el-form-item label="规则状态">
        <div class="rules-stack">
          <div class="rules-row">
            <el-tag :type="isCloud ? 'success' : 'info'">{{ sourceTagText }}</el-tag>
            <el-tag v-if="isFallback" type="warning">已熔断回退</el-tag>
            <el-tag effect="plain">{{ versionText }}</el-tag>
            <el-tag v-if="status.gameVersion" type="info" effect="plain">
              游戏版本 {{ status.gameVersion }}
            </el-tag>
            <span class="rules-status-text">{{ statusText }}</span>
          </div>
          <span class="hint-text">
            上次检查：{{ lastCheckedText }}
            <template v-if="status.publishedAt"> · 规则发布时间：{{ formatDateTime(status.publishedAt) }}</template>
            <template v-if="status.minAppVersion"> · 最低客户端 v{{ status.minAppVersion }}</template>
          </span>
          <span class="hint-text">
            用于物品解析、词缀匹配、查价目录补丁与国际服文案还原；启动时静默检查一次，支持零重启热切换。
          </span>
          <el-alert
            v-if="!available"
            title="当前为非桌面预览环境，分析规则热更新仅在 Electron 客户端中可用。"
            type="info"
            :closable="false"
            show-icon
          />
          <el-alert
            v-if="status.fallbackReason"
            :title="fallbackMessage"
            type="warning"
            :closable="false"
            show-icon
          />
          <el-alert
            v-if="visibleLastError"
            :title="visibleLastError"
            type="error"
            :closable="false"
            show-icon
          />
          <div class="rules-actions">
            <el-button
              :icon="Refresh"
              :loading="checking"
              :disabled="busy || !available"
              @click="handleCheckUpdate"
            >检查规则更新</el-button>
            <el-button
              v-if="isCloud"
              type="warning"
              plain
              :loading="resetting"
              :disabled="busy || !available"
              @click="handleResetBuiltin"
            >切回内置规则</el-button>
            <el-button
              v-else-if="isFallback"
              type="warning"
              plain
              :loading="resetting || checking"
              :disabled="busy || !available"
              @click="handleRecoverFallback"
            >解除熔断并重试</el-button>
          </div>
        </div>
      </el-form-item>
      <el-form-item v-if="status.notes" label="更新说明">
        <div class="rules-notes">{{ status.notes }}</div>
      </el-form-item>
    </el-form>
  </el-card>
</template>

<script setup>
import { computed, onMounted } from 'vue'
import { storeToRefs } from 'pinia'
import { ElMessage } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import { useAnalysisRulesStore } from '@/stores/analysisRules'

defineProps({
  compact: {
    type: Boolean,
    default: false
  }
})

const store = useAnalysisRulesStore()
const { status, checking, resetting, available, isCloud, isFallback, busy } = storeToRefs(store)

const sourceTagText = computed(() => (isCloud.value ? '云端热更' : '安装包内置'))

const versionText = computed(() => {
  const current = status.value
  const id = current.releaseId || (!isCloud.value ? current.builtinReleaseId : '')
  const seq = Number(current.ruleSeq) > 0
    ? Number(current.ruleSeq)
    : (!isCloud.value && Number(current.builtinRuleSeq) > 0 ? Number(current.builtinRuleSeq) : 0)
  if (id && seq > 0) return `${id} (#${seq})`
  if (id) return id
  if (seq > 0) return `#${seq}`
  return isCloud.value ? '云端版本' : '内置默认'
})

const statusText = computed(() => ({
  idle: isCloud.value ? '云端规则运行中' : '使用安装包内置规则',
  checking: '正在检查规则更新…',
  downloading: '正在下载并校验规则包…',
  updated: '已热更新生效',
  'up-to-date': '当前已是最新规则',
  'not-modified': '当前已是最新规则',
  fallback: '云端规则异常，已自动回退内置规则',
  error: '规则检查失败'
})[status.value.status] || (isCloud.value ? '云端规则运行中' : '使用安装包内置规则'))

const lastCheckedText = computed(() => (
  status.value.lastCheckedAt ? formatDateTime(status.value.lastCheckedAt) : '尚未检查'
))

const compactStatusHint = computed(() => (
  checking.value ? '正在检查更新…' : `上次检查 ${lastCheckedText.value}`
))

const fallbackMessage = computed(() => (
  status.value.fallbackReason
    ? `云端规则触发保护熔断，已自动切回安装包内置规则：${status.value.fallbackReason}`
    : '云端规则触发保护熔断，已自动切回安装包内置规则'
))

const visibleLastError = computed(() => {
  const err = String(status.value.lastError || '').trim()
  if (!err) return ''
  const reason = String(status.value.fallbackReason || '').trim()
  if (reason && reason.includes(err)) return ''
  return err
})

function formatDateTime(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? String(value || '') : date.toLocaleString('zh-CN', { hour12: false })
}

async function handleCheckUpdate() {
  const beforeKey = `${status.value.source}:${status.value.releaseId}:${status.value.ruleSeq}`
  try {
    const next = await store.checkUpdate()
    if (next?.lastError) {
      ElMessage.error(next.lastError)
      return
    }
    const afterKey = `${next?.source}:${next?.releaseId}:${next?.ruleSeq}`
    if (afterKey !== beforeKey) {
      ElMessage.success(next?.source === 'cloud'
        ? `分析规则已热更新至 ${next.releaseId || `#${next.ruleSeq}`}`
        : '已同步为当前安装包内置规则')
    } else {
      ElMessage.info('当前已是最新分析规则')
    }
  } catch (error) {
    ElMessage.error(error?.message || '检查规则更新失败')
  }
}

async function handleResetBuiltin() {
  try {
    const next = await store.resetToBuiltin()
    if (next?.lastError) {
      ElMessage.error(next.lastError)
      return
    }
    ElMessage.success('已切回安装包内置分析规则')
  } catch (error) {
    ElMessage.error(error?.message || '切回内置规则失败')
  }
}

async function handleRecoverFallback() {
  try {
    await store.resetToBuiltin({ clearQuarantine: true })
    const next = await store.checkUpdate()
    if (next?.lastError) {
      ElMessage.error(next.lastError)
      return
    }
    if (next?.source === 'cloud') {
      ElMessage.success(`已重新加载云端分析规则 ${next.releaseId || `#${next.ruleSeq}`}`)
    } else {
      ElMessage.success('已清除熔断记录，当前使用安装包内置规则')
    }
  } catch (error) {
    ElMessage.error(error?.message || '解除熔断并重试失败')
  }
}

onMounted(() => {
  void store.loadStatus()
})
</script>

<style scoped lang="less">
.rules-stack {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.rules-row,
.rules-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.rules-status-text {
  color: var(--text-primary);
  font-size: 13px;
}

.rules-notes {
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid var(--border-base);
  border-radius: 6px;
  background: var(--bg-tertiary, var(--surface-2));
  color: var(--text-primary);
  font-size: 13px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.analysis-rules-compact {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.analysis-rules-compact__main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.analysis-rules-compact__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.analysis-rules-compact__label {
  color: var(--el-text-color-secondary, var(--text-secondary));
  font-size: 13px;
}

.analysis-rules-compact__version {
  color: var(--text-primary);
  font-size: 13px;
}

.analysis-rules-compact__sub {
  color: var(--el-text-color-secondary, var(--text-secondary));
  font-size: 12px;
}

.analysis-rules-compact__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.analysis-rules-compact__notes {
  margin: 0;
  color: var(--el-text-color-secondary, var(--text-secondary));
  font-size: 12px;
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.analysis-rules-compact__alert {
  margin-top: 2px;
}
</style>
