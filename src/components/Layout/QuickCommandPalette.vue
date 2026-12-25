<template>
  <el-dialog
    v-model="visible"
    class="quick-command-palette-dialog"
    width="min(580px, 92vw)"
    :show-close="false"
    :lock-scroll="true"
    align-center
    append-to-body
    @closed="handleClosed"
  >
    <div class="palette-shell" role="combobox" aria-expanded="true" aria-haspopup="listbox">
      <div class="palette-input-row">
        <el-icon class="palette-search-icon"><Search /></el-icon>
        <input
          ref="inputRef"
          v-model="query"
          type="text"
          class="palette-input"
          placeholder="搜索功能、设置项或快捷动作（支持拼音如 cj / kjj）…"
          aria-label="快速命令搜索"
          autocomplete="off"
          @keydown="handleInputKeydown"
        />
        <kbd class="palette-kbd">Esc</kbd>
      </div>

      <div ref="listRef" class="palette-results" role="listbox" aria-label="匹配命令列表">
        <template v-if="results.length">
          <button
            v-for="(item, index) in results"
            :key="item.id"
            :ref="el => setItemRef(el, index)"
            type="button"
            role="option"
            :aria-selected="index === activeIndex"
            class="palette-item"
            :class="{ 'is-active': index === activeIndex, 'is-disabled-feature': item.disabledFeature }"
            @mouseenter="activeIndex = index"
            @click="executeCommand(item)"
          >
            <div class="palette-item-main">
              <span class="palette-category-tag" :class="`is-${item.category}`">
                {{ item.categoryLabel }}
              </span>
              <div class="palette-item-text">
                <div class="palette-item-title">{{ item.title }}</div>
                <div v-if="item.subtitle" class="palette-item-subtitle">{{ item.subtitle }}</div>
              </div>
            </div>
            <div class="palette-item-meta">
              <span v-if="item.badge" class="palette-badge" :class="{ 'is-add': item.disabledFeature }">
                {{ item.badge }}
              </span>
              <el-icon class="palette-enter-icon"><Right /></el-icon>
            </div>
          </button>
        </template>
        <el-empty
          v-else
          :image-size="48"
          class="palette-empty"
          :description="`未找到与「${query}」匹配的页面、设置或动作`"
        />
      </div>

      <div class="palette-footer">
        <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>Enter</kbd> 执行</span>
        <span><kbd>Esc</kbd> 关闭</span>
        <span class="palette-footer-spacer" />
        <span><kbd>Ctrl</kbd>+<kbd>K</kbd> 随时唤起</span>
      </div>
    </div>
  </el-dialog>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Right, Search } from '@element-plus/icons-vue'
import { currentServer } from '@/utils/serverContext.js'
import { useFeatureModulesStore } from '@/stores/featureModules'
import { enableFeatureModule } from '@/features/featureRuntime.js'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { useServerMismatchStore } from '@/stores/serverMismatch'
import { useTheme } from '@/theme/useTheme.js'
import { electronApi } from '@/api/electron'
import { buildQuickCommandIndex, searchQuickCommands } from './quickCommandIndex.js'

const router = useRouter()
const featureStore = useFeatureModulesStore()
const settingsStore = useSettingsStore()
const serverMismatchStore = useServerMismatchStore()
const { resolvedTheme, toggleTheme } = useTheme()

const visible = ref(false)
const query = ref('')
const activeIndex = ref(0)
const inputRef = ref(null)
const listRef = ref(null)
const itemRefs = new Map()

const allCommands = computed(() => buildQuickCommandIndex({
  catalog: featureStore.catalog,
  disabledFeatureIds: featureStore.disabledFeatureIds,
  capabilities: currentServer.capabilities,
  serverId: currentServer.id,
  emergencyStopShortcut: settingsStore.globalShortcuts?.end || 'Alt+3',
  resolvedTheme: resolvedTheme.value
}))

const results = computed(() => searchQuickCommands(allCommands.value, query.value, { limit: 24 }))

watch(results, (next) => {
  if (!next.length) {
    activeIndex.value = 0
  } else if (activeIndex.value >= next.length) {
    activeIndex.value = 0
  }
})

watch(query, () => {
  activeIndex.value = 0
})

function setItemRef(el, index) {
  if (el) itemRefs.set(index, el)
  else itemRefs.delete(index)
}

function isCaptureOrEditableTarget(event) {
  if (document.querySelector('.key-capture.capturing')) return true
  const target = event?.target
  if (!target || typeof target !== 'object') return false
  if (target.closest?.('.key-capture, .sequence-editor')) return true
  const tag = String(target.tagName || '').toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  return false
}

function openPalette() {
  query.value = ''
  activeIndex.value = 0
  visible.value = true
  void nextTick(() => {
    inputRef.value?.focus?.()
  })
}

function closePalette() {
  visible.value = false
}

function handleClosed() {
  query.value = ''
  activeIndex.value = 0
  itemRefs.clear()
}

function scrollActiveIntoView() {
  const el = itemRefs.get(activeIndex.value)
  el?.scrollIntoView?.({ block: 'nearest' })
}

function handleInputKeydown(event) {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    if (!results.value.length) return
    activeIndex.value = (activeIndex.value + 1) % results.value.length
    scrollActiveIntoView()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    if (!results.value.length) return
    activeIndex.value = (activeIndex.value - 1 + results.value.length) % results.value.length
    scrollActiveIntoView()
  } else if (event.key === 'Enter') {
    event.preventDefault()
    const current = results.value[activeIndex.value]
    if (current) void executeCommand(current)
  } else if (event.key === 'Escape') {
    event.preventDefault()
    closePalette()
  }
}

function handleGlobalKeydown(event) {
  const isCtrlK = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
    && String(event.key || '').toLowerCase() === 'k'
  if (!isCtrlK) return

  if (visible.value) {
    event.preventDefault()
    closePalette()
    return
  }

  if (isCaptureOrEditableTarget(event)) return

  event.preventDefault()
  openPalette()
}

async function executeCommand(command) {
  const action = command?.action
  if (!action) return
  closePalette()

  if (action.type === 'navigate') {
    await router.push(action.path)
    return
  }

  if (action.type === 'enable-and-navigate') {
    const featureLabel = featureStore.catalog.find(item => item.id === action.featureId)?.label || command.title
    const result = await enableFeatureModule(action.featureId, { store: featureStore })
    if (!result?.success) {
      ElMessage.error(`${featureLabel}添加失败：${(result?.warnings || []).join('；')}`)
      return
    }
    if (result.warnings?.length) {
      ElMessage.warning(`${featureLabel}已添加；${result.warnings.join('；')}`)
    } else {
      ElMessage.success(
        featureLabel === command.title
          ? `已添加「${command.title}」并打开`
          : `已添加「${featureLabel}」模块并打开${command.title}`
      )
    }
    await router.push(action.path)
    return
  }

  if (action.type === 'emergency-stop') {
    try {
      const result = await electronApi.emergencyStopAll()
      const stopped = Array.isArray(result?.stopped) ? result.stopped : []
      if (stopped.length) {
        ElMessage.success(`已急停：${stopped.join('、')}`)
      } else {
        ElMessage.info('当前没有运行中的自动化任务')
      }
    } catch (error) {
      ElMessage.error(error?.message || '紧急停止失败')
    }
    return
  }

  if (action.type === 'toggle-theme') {
    toggleTheme()
    ElMessage.success(resolvedTheme.value === 'dark' ? '已切换为深色主题' : '已切换为亮色主题')
    return
  }

  if (action.type === 'refresh-status') {
    const response = settingsStore.dpiMode === 'auto'
      ? await settingsStore.refreshDpiScale({ force: true })
      : await settingsStore.refreshGameDisplayMode({ force: true })
    const raw = response?.result ?? response
    if (raw?.serverMismatch) {
      serverMismatchStore.applyStatus(raw.serverMismatch)
    } else {
      await serverMismatchStore.refresh({ force: true })
    }
    ElMessage.success('已刷新游戏窗口与状态检测')
    return
  }

  if (action.type === 'open-onboarding') {
    window.dispatchEvent(new CustomEvent('exile-open-onboarding'))
    return
  }

  if (action.type === 'open-more-features') {
    window.dispatchEvent(new CustomEvent('exile-open-more-features'))
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleGlobalKeydown)
  window.addEventListener('exile-open-command-palette', openPalette)
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('exile-open-command-palette', openPalette)
})
</script>

<style scoped lang="less">
.palette-shell {
  display: flex;
  flex-direction: column;
  background: var(--surface-1, var(--bg-primary));
  border-radius: var(--border-radius-md);
  overflow: hidden;
}

.palette-input-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border-base);
}

.palette-search-icon {
  font-size: 18px;
  color: var(--brand-color);
  flex: 0 0 auto;
}

.palette-input {
  flex: 1 1 auto;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 14px;
  font-family: inherit;

  &::placeholder {
    color: var(--text-secondary);
  }
}

.palette-kbd {
  flex: 0 0 auto;
  padding: 2px 6px;
  border-radius: 4px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-secondary);
  font-size: 11px;
  font-family: var(--font-numeric, Consolas, monospace);
}

.palette-results {
  max-height: min(56vh, 400px);
  overflow-y: auto;
  padding: 6px;
}

.palette-item {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: var(--border-radius-sm);
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  transition: background-color .12s ease, border-color .12s ease;

  &.is-active {
    background: color-mix(in srgb, var(--brand-color) 13%, var(--surface-2, var(--bg-secondary)));
    border-color: color-mix(in srgb, var(--brand-color) 38%, transparent);

    .palette-enter-icon {
      opacity: 1;
      color: var(--brand-color);
    }
  }

  &.is-disabled-feature .palette-item-title {
    color: var(--text-regular);
  }
}

.palette-item-main {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1 1 auto;
}

.palette-category-tag {
  flex: 0 0 auto;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 11px;
  border: 1px solid var(--border-base);
  color: var(--text-secondary);
  background: var(--surface-2, var(--bg-secondary));

  &.is-feature {
    color: var(--brand-color);
    border-color: color-mix(in srgb, var(--brand-color) 35%, var(--border-base));
  }

  &.is-action {
    color: var(--success-color);
    border-color: color-mix(in srgb, var(--success-color) 35%, var(--border-base));
  }
}

.palette-item-text {
  min-width: 0;
  flex: 1 1 auto;
}

.palette-item-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.palette-item-subtitle {
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.palette-item-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}

.palette-badge {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--surface-2, var(--bg-secondary));
  border: 1px solid var(--border-base);
  color: var(--text-secondary);

  &.is-add {
    color: var(--brand-color);
    border-color: color-mix(in srgb, var(--brand-color) 40%, transparent);
    background: color-mix(in srgb, var(--brand-color) 10%, transparent);
  }
}

.palette-enter-icon {
  font-size: 14px;
  opacity: 0.35;
  color: var(--text-secondary);
}

.palette-empty {
  padding: 28px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--text-secondary);
}

.palette-footer {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 14px;
  border-top: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  font-size: 11px;
  color: var(--text-secondary);

  kbd {
    display: inline-block;
    padding: 1px 5px;
    margin-right: 3px;
    border-radius: 3px;
    border: 1px solid var(--border-base);
    background: var(--surface-1, var(--bg-primary));
    font-family: var(--font-numeric, Consolas, monospace);
    font-size: 10px;
    color: var(--text-regular);
  }
}

.palette-footer-spacer {
  flex: 1 1 auto;
}
</style>

<style lang="less">
.quick-command-palette-dialog {
  .el-dialog__header {
    display: none;
  }

  .el-dialog__body {
    padding: 0;
  }
}
</style>
