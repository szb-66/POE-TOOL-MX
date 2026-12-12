<template>
  <el-dialog
    :model-value="modelValue"
    title="从游戏 Ctrl+C 导入装备"
    width="min(680px, 92vw)"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="import-body">
      <p class="import-tip">
        在流放之路游戏中将鼠标悬停于装备上按 <kbd>Ctrl+C</kbd>（或 <kbd>Ctrl+Alt+C</kbd>），粘贴下方文本或直接点击一键读取剪贴板；同样兼容 PoB 装备文本。
      </p>

      <div class="import-toolbar">
        <el-button size="small" type="primary" plain @click="readFromClipboard">一键读取剪贴板</el-button>
        <el-button size="small" :disabled="!rawText" @click="rawText = ''">清空</el-button>
      </div>

      <el-input
        v-model="rawText"
        type="textarea"
        :rows="10"
        resize="vertical"
        placeholder="粘贴 POE 游戏内 Ctrl+C 文本或 PoB 物品文本..."
        class="import-textarea"
      />

      <el-alert
        v-if="importError"
        :title="importError"
        type="error"
        show-icon
        :closable="false"
      />

      <section v-if="diagnostics" class="diag-box">
        <div class="diag-header">
          <b>导入诊断</b>
          <div class="diag-tags">
            <el-tag size="small" type="info">{{ diagnostics.language === 'en' ? '国际服英文' : '国服中文' }}</el-tag>
            <el-tag size="small" type="success">已匹配 {{ diagnostics.matchedCount }} 条词缀</el-tag>
            <el-tag v-if="diagnostics.unmappedCount" size="small" type="warning">
              未映射 {{ diagnostics.unmappedCount }} 条（标黄只读保留）
            </el-tag>
          </div>
        </div>
        <p class="diag-summary">
          底材：<b>{{ diagnostics.baseDisplayName || diagnostics.baseName }}</b>（{{ diagnostics.itemClass }}）
        </p>
        <div v-if="diagnostics.warnings?.length" class="diag-warnings">
          <small v-for="(warn, idx) in diagnostics.warnings" :key="idx">提示：{{ warn }}</small>
        </div>
        <div v-if="diagnostics.unmappedLines?.length" class="diag-unmapped">
          <b>以下词缀未能精确映射到当前词缀池，已作为只读占位词缀保留在装备上：</b>
          <ul>
            <li v-for="(line, idx) in diagnostics.unmappedLines" :key="idx">{{ line }}</li>
          </ul>
        </div>
      </section>
    </div>

    <template #footer>
      <div class="dialog-footer">
        <el-button @click="close">关闭</el-button>
        <el-button
          type="primary"
          :loading="importing"
          :disabled="!rawText.trim()"
          @click="submitImport"
        >
          解析并导入到工作台
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref, watch } from 'vue'
import { useCraftingStore } from '../craftingStore.js'

const props = defineProps({
  modelValue: { type: Boolean, default: false }
})

const emit = defineEmits(['update:modelValue', 'imported'])

const store = useCraftingStore()
const rawText = ref('')
const importing = ref(false)
const importError = ref('')
const diagnostics = ref(null)

watch(() => props.modelValue, (open) => {
  if (open) {
    importError.value = ''
    diagnostics.value = null
  }
})

async function readFromClipboard() {
  importError.value = ''
  try {
    if (!navigator?.clipboard?.readText) {
      throw new Error('当前环境不支持自动读取剪贴板，请直接在下方文本框按 Ctrl+V 粘贴')
    }
    const text = await navigator.clipboard.readText()
    if (!text || !text.trim()) {
      ElMessage.warning('剪贴板为空，请先在游戏内按 Ctrl+C 复制装备')
      return
    }
    rawText.value = text
  } catch (error) {
    importError.value = error?.message || '读取剪贴板失败，请手动按 Ctrl+V 粘贴'
  }
}

async function submitImport() {
  if (!rawText.value.trim() || importing.value) return
  importing.value = true
  importError.value = ''
  diagnostics.value = null
  try {
    const { view, diagnostics: diag } = await store.importClipboard(rawText.value)
    diagnostics.value = diag
    emit('imported', { view, diagnostics: diag })
    if (!diag?.unmappedCount && !diag?.warnings?.length) {
      ElMessage.success(`已成功导入「${view.base?.displayName || view.base?.name}」`)
      close()
    } else {
      ElMessage.warning(`已导入装备，存在 ${diag.unmappedCount || 0} 条未映射词缀（已在装备卡标黄保留）`)
    }
  } catch (error) {
    importError.value = error?.message || '无法解析装备文本，请确认粘贴了完整的 POE 装备信息'
  } finally {
    importing.value = false
  }
}

function close() {
  emit('update:modelValue', false)
}
</script>

<style scoped lang="less">
.import-body {
  display: grid;
  gap: 10px;
}
.import-tip {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.5;
  kbd {
    padding: 1px 5px;
    border: 1px solid var(--el-border-color);
    border-radius: 3px;
    background: var(--el-fill-color-light);
    font-family: var(--font-numeric);
    font-size: 11px;
  }
}
.import-toolbar {
  display: flex;
  gap: 8px;
}
.import-textarea :deep(textarea) {
  font-family: var(--font-numeric);
  font-size: 12px;
  line-height: 1.45;
}
.diag-box {
  display: grid;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  background: var(--el-fill-color-extra-light);
}
.diag-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.diag-tags {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.diag-summary {
  margin: 0;
  font-size: 12px;
  color: var(--text-regular);
}
.diag-warnings {
  display: grid;
  gap: 2px;
  small { color: var(--el-color-warning); }
}
.diag-unmapped {
  padding: 8px 10px;
  border: 1px solid rgba(232, 198, 90, 0.45);
  border-radius: 5px;
  background: rgba(232, 198, 90, 0.08);
  b { display: block; font-size: 12px; color: var(--el-color-warning); margin-bottom: 4px; }
  ul { margin: 0; padding-left: 18px; font-size: 12px; color: var(--text-primary); }
}
.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
