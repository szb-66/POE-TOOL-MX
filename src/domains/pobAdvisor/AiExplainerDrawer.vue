<template>
  <el-drawer
    v-model="store.aiDrawerOpen"
    title="AI 构筑解读与追问（可选 BYOK）"
    size="min(460px, 96vw)"
    destroy-on-close
  >
    <div class="ai-drawer">
      <p class="ai-hint">数值来自本地 PoB。AI 仅解读构筑，API Key 加密保存在本机。</p>

      <el-collapse v-model="configExpanded" class="mt-12">
        <el-collapse-item title="模型接口配置（兼容 OpenAI / DeepSeek / 本地 Ollama）" name="cfg">
          <el-form label-position="top" size="small">
            <el-form-item label="启用 BYOK AI 解读">
              <el-switch v-model="form.enabled" />
            </el-form-item>
            <el-form-item label="API Base URL">
              <el-input v-model="form.baseUrl" placeholder="https://api.openai.com/v1" />
            </el-form-item>
            <el-form-item label="Model 名称">
              <el-input v-model="form.model" placeholder="gpt-4o-mini / deepseek-chat / qwen2.5:7b" />
            </el-form-item>
            <el-form-item :label="store.status.aiConfig.hasApiKey ? 'API Key（已加密保存，留空则保持不变）' : 'API Key'">
              <el-input v-model="form.apiKey" type="password" show-password placeholder="sk-..." />
            </el-form-item>
            <div class="cfg-actions">
              <el-button type="primary" :loading="saving" @click="saveConfig">保存配置</el-button>
              <el-button v-if="store.status.aiConfig.hasApiKey" type="danger" plain @click="clearKey">清除 Key</el-button>
            </div>
          </el-form>
        </el-collapse-item>
      </el-collapse>

      <div class="quick-row">
        <el-button
          type="primary"
          size="small"
          :loading="store.aiLoading"
          :disabled="!store.report"
          @click="store.askAi('', 'summary')"
        >
          一键生成阶段提升路线总结
        </el-button>
      </div>

      <el-alert v-if="store.aiError" :title="store.aiError" type="error" :closable="false" show-icon class="mt-8" />

      <div class="chat-box">
        <div v-if="!store.aiMessages.length" class="chat-empty">
          生成提升建议，或在下方输入问题，按 Ctrl + Enter 发送。
        </div>
        <div
          v-for="(msg, idx) in store.aiMessages"
          :key="idx"
          class="chat-msg"
          :class="msg.role"
        >
          <div class="msg-role">{{ msg.role === 'user' ? '你' : 'AI 构筑顾问' }}</div>
          <div class="msg-content">{{ msg.content }}</div>
        </div>
      </div>

      <div class="input-row">
        <el-input
          v-model="question"
          type="textarea"
          :rows="2"
          placeholder="追问：例如“为什么先换手套比先升 21 级宝石划算？”"
          @keydown.ctrl.enter="sendQuestion"
        />
        <el-button type="primary" :loading="store.aiLoading" :disabled="!question.trim() || !store.report" @click="sendQuestion">
          发送
        </el-button>
      </div>
    </div>
  </el-drawer>
</template>

<script setup>
import { reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { usePobAdvisorStore } from './advisorStore.js'

const store = usePobAdvisorStore()
const configExpanded = ref([])
const saving = ref(false)
const question = ref('')

const form = reactive({
  enabled: false,
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  apiKey: ''
})

watch(() => store.aiDrawerOpen, open => {
  if (!open) return
  const cfg = store.status.aiConfig || {}
  form.enabled = Boolean(cfg.enabled)
  form.baseUrl = cfg.baseUrl || 'https://api.openai.com/v1'
  form.model = cfg.model || 'gpt-4o-mini'
  form.apiKey = ''
  if (!cfg.enabled || !cfg.hasApiKey) configExpanded.value = ['cfg']
})

async function saveConfig() {
  saving.value = true
  try {
    const res = await store.saveAiConfig({
      enabled: form.enabled,
      baseUrl: form.baseUrl,
      model: form.model,
      apiKey: form.apiKey
    })
    if (res?.success) {
      form.apiKey = ''
      configExpanded.value = []
      ElMessage.success('AI 配置已保存')
    } else {
      ElMessage.error(res?.error?.message || '保存失败')
    }
  } finally {
    saving.value = false
  }
}

async function clearKey() {
  saving.value = true
  try {
    const res = await store.saveAiConfig({
      enabled: false,
      baseUrl: form.baseUrl,
      model: form.model,
      clearApiKey: true
    })
    if (res?.success) {
      form.enabled = false
      form.apiKey = ''
      ElMessage.success('已清除本机 API Key')
    }
  } finally {
    saving.value = false
  }
}

async function sendQuestion() {
  const q = question.value.trim()
  if (!q || store.aiLoading) return
  question.value = ''
  await store.askAi(q, 'qa')
}
</script>

<style scoped lang="less">
.ai-hint { margin: 0; font-size: 13px; color: var(--text-secondary); }
.ai-drawer { display: flex; flex-direction: column; min-height: 100%; }
.mt-12 { margin-top: 12px; }
.mt-8 { margin-top: 8px; }
.cfg-actions { display: flex; gap: 8px; }
.quick-row { margin-top: 12px; }
.chat-box {
  flex: 1 0 120px;
  max-height: 48vh;
  overflow-y: auto;
  margin: 12px 0;
  padding: 10px;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: var(--bg-secondary);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.chat-empty { color: var(--text-secondary); font-size: 12.5px; line-height: 1.6; padding: 12px 4px; }
.chat-msg {
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-primary);
  border: 1px solid var(--border-base);
}
.chat-msg.user { border-color: var(--el-color-primary-light-5); }
.msg-role { font-size: 11.5px; color: var(--text-secondary); margin-bottom: 4px; }
.msg-content { font-size: 13px; line-height: 1.65; white-space: pre-wrap; word-break: break-word; }
.input-row { position: sticky; bottom: 0; background: var(--el-drawer-bg-color); display: flex; gap: 8px; align-items: flex-end; }
</style>
