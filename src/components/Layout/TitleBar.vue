<template>
  <div class="title-bar">
    <div class="title-content">
      <img :src="appLogo" alt="" class="app-logo" />
      <span class="app-title">流放助手</span>
      <button
        class="server-badge"
        :class="`server-badge--${currentServer.id}`"
        type="button"
        :title="`当前为${currentServer.label}模式，点击前往设置切换`"
        @click="openServerSettings"
      >{{ currentServer.label }}</button>

      <el-popover
        v-model:visible="gamePopoverVisible"
        trigger="click"
        placement="bottom-start"
        :width="292"
        popper-class="titlebar-status-popover"
      >
        <template #reference>
          <button
            class="status-capsule game-capsule"
            :class="`is-${gameConnection.tone}`"
            type="button"
            :title="`游戏连接状态：${gameConnection.label}（点击查看详情）`"
          >
            <span class="capsule-dot" />
            <span class="capsule-text">{{ gameConnection.label }}</span>
          </button>
        </template>

        <div class="popover-panel">
          <div class="popover-head">
            <strong>游戏连接与画面</strong>
            <el-tag
              size="small"
              :type="gameConnection.tone === 'success' ? 'success' : gameConnection.tone === 'warning' ? 'warning' : 'info'"
              effect="plain"
            >
              {{ gameConnection.label }}
            </el-tag>
          </div>
          <p class="popover-detail">{{ gameConnection.detail }}</p>
          <dl class="popover-meta">
            <div>
              <dt>显示模式</dt>
              <dd>{{ gameConnection.displayModeLabel }}</dd>
            </div>
            <div v-if="gameConnection.windowTitle">
              <dt>当前窗口</dt>
              <dd :title="gameConnection.windowTitle">{{ gameConnection.windowTitle }}</dd>
            </div>
          </dl>
          <p v-if="gameConnection.displayModeHint" class="popover-hint">{{ gameConnection.displayModeHint }}</p>
          <div class="popover-actions">
            <el-button size="small" :icon="Refresh" :loading="refreshingGame" @click="refreshGameDetection">
              刷新检测
            </el-button>
            <el-button size="small" type="primary" plain @click="goToRoute(gameConnection.actionRoute)">
              {{ gameConnection.actionLabel }}
            </el-button>
          </div>
        </div>
      </el-popover>

      <el-popover
        v-model:visible="activityPopoverVisible"
        trigger="click"
        placement="bottom-start"
        :width="312"
        popper-class="titlebar-status-popover"
      >
        <template #reference>
          <button
            class="status-capsule activity-capsule"
            :class="{ 'is-running': hasActiveTasks }"
            type="button"
            :title="hasActiveTasks ? `当前运行中 ${activeTaskCount} 项任务，按 ${emergencyStopShortcut} 随时急停` : `待命状态，按 ${emergencyStopShortcut} 随时急停`"
          >
            <span class="capsule-dot" :class="{ 'is-pulse': hasActiveTasks }" />
            <span v-if="hasActiveTasks" class="capsule-text">
              运行中 {{ activeTaskCount }} 项 · 急停 <kbd class="capsule-kbd">{{ emergencyStopShortcut }}</kbd>
            </span>
            <span v-else class="capsule-text">
              急停 <kbd class="capsule-kbd">{{ emergencyStopShortcut }}</kbd>
            </span>
          </button>
        </template>

        <div class="popover-panel">
          <div class="popover-head">
            <strong>运行状态与安全急停</strong>
            <el-tag size="small" :type="hasActiveTasks ? 'success' : 'info'" effect="plain">
              {{ hasActiveTasks ? `运行中 ${activeTaskCount} 项` : '全部待命' }}
            </el-tag>
          </div>

          <el-button
            class="emergency-stop-btn"
            type="danger"
            size="small"
            :loading="emergencyStopping"
            @click="handleEmergencyStop"
          >
            立即全部急停（{{ emergencyStopShortcut }}）
          </el-button>

          <div v-if="activeTasks.length" class="task-list">
            <button
              v-for="task in activeTasks"
              :key="task.id"
              type="button"
              class="task-row"
              @click="goToRoute(task.route)"
            >
              <span class="task-dot" :class="{ 'is-input': task.activeInput }" />
              <span class="task-copy">
                <strong>{{ task.label }}</strong>
                <small>{{ task.detail }}</small>
              </span>
              <el-icon class="task-arrow"><ArrowRight /></el-icon>
            </button>
          </div>
          <p v-else class="popover-empty">当前没有运行中的自动化任务</p>

          <div class="popover-footer">
            <span>游戏内随时按 <kbd class="inline-kbd">{{ emergencyStopShortcut }}</kbd> 停止</span>
            <button type="button" class="popover-link" @click="goToRoute(settingsRoute('general'))">修改急停键</button>
          </div>
        </div>
      </el-popover>

      <button
        v-if="updateEntryVisible"
        class="update-entry"
        type="button"
        :disabled="updateEntryDisabled"
        :title="updateEntryText"
        @click="handleUpdateEntry"
      >{{ updateEntryText }}</button>
    </div>

    <div class="window-controls">
      <button
        class="control-btn search-trigger"
        type="button"
        title="快速搜索与跳转 (Ctrl+K)"
        aria-label="快速搜索与跳转"
        @click="openCommandPalette"
      >
        <el-icon><Search /></el-icon>
      </button>
      <button
        class="control-btn theme-toggle"
        type="button"
        :title="resolvedTheme === 'dark' ? '切换至亮色' : '切换至暗色'"
        :aria-label="resolvedTheme === 'dark' ? '切换至亮色' : '切换至暗色'"
        @click="toggleTheme"
      >
        <el-icon><Sunny v-if="resolvedTheme === 'dark'" /><Moon v-else /></el-icon>
      </button>
      <div
        class="control-btn"
        :class="{ active: isAlwaysOnTop }"
        :title="isAlwaysOnTop ? '取消置顶' : '置顶'"
        @click="toggleAlwaysOnTop"
      >
        <svg
          class="pin-icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M8 3h8l-1 2v5l3 3v2H6v-2l3-3V5L8 3Z" />
          <path d="M12 15v6" />
        </svg>
      </div>
      <div class="control-btn" title="最小化" @click="minimizeWindow">
        <el-icon><Minus /></el-icon>
      </div>
      <div class="control-btn" title="最大化" @click="maximizeWindow">
        <el-icon><FullScreen /></el-icon>
      </div>
      <div class="control-btn close-btn" title="关闭" @click="closeWindow">
        <el-icon><Close /></el-icon>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, h, ref, onMounted } from 'vue'
import { storeToRefs } from 'pinia'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowRight, Close, FullScreen, Minus, Moon, Refresh, Search, Sunny } from '@element-plus/icons-vue'
import { useTheme } from '../../theme/useTheme'
import { electronApi } from '@/api/electron'
import { currentServer } from '@/utils/serverContext.js'
import { settingsRoute } from '@/router/settingsNavigation'
import { useApplicationUpdateStore } from '@/stores/applicationUpdate'
import { useGlobalActivityStore } from '@/stores/globalActivity'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { useServerMismatchStore } from '@/stores/serverMismatch'
import { useScriptStore } from '@/stores/script'
import { useCombatStore } from '@/stores/combat'
import { useBagStore } from '@/stores/bag'
import { useStashPickupStore } from '@/stores/stashPickup'
import { useJunfengStore } from '@/stores/junfeng'
import { useMapTrackerStore } from '@/stores/mapTracker'
import { usePriceCheckStore } from '@/stores/priceCheck'
import { useChaosRecipeStore } from '@/stores/chaosRecipe'
import { useFaustusStore } from '@/domains/faustus/faustusStore'
import { useSanctumStore } from '@/domains/sanctum/sanctumStore'
import { createApplicationUpdateEntryActionRunner } from '@/utils/applicationUpdateAction'
import ReleaseNotesContent from '@/components/common/ReleaseNotesContent.vue'
import appLogo from '@/assets/images/LOGO-dark.png'

const { resolvedTheme, toggleTheme } = useTheme()
const router = useRouter()
const isAlwaysOnTop = ref(false)
const gamePopoverVisible = ref(false)
const activityPopoverVisible = ref(false)
const refreshingGame = ref(false)

const settingsStore = useSettingsStore()
const serverMismatchStore = useServerMismatchStore()
const globalActivity = useGlobalActivityStore()
globalActivity.bindSources({
  settings: settingsStore,
  serverMismatch: serverMismatchStore,
  script: useScriptStore(),
  combat: useCombatStore(),
  bag: useBagStore(),
  stashPickup: useStashPickupStore(),
  junfeng: useJunfengStore(),
  mapTracker: useMapTrackerStore(),
  priceCheck: usePriceCheckStore(),
  chaosRecipe: useChaosRecipeStore(),
  faustus: useFaustusStore(),
  sanctum: useSanctumStore()
})

const {
  gameConnection,
  activeTasks,
  activeTaskCount,
  hasActiveTasks,
  emergencyStopShortcut,
  emergencyStopping
} = storeToRefs(globalActivity)

function openServerSettings() {
  void router.push(settingsRoute('general'))
}

function openCommandPalette() {
  window.dispatchEvent(new CustomEvent('exile-open-command-palette'))
}

function goToRoute(target) {
  gamePopoverVisible.value = false
  activityPopoverVisible.value = false
  if (target) void router.push(target)
}

async function refreshGameDetection() {
  if (refreshingGame.value) return
  refreshingGame.value = true
  try {
    await Promise.allSettled([
      settingsStore.refreshDpiScale(),
      settingsStore.refreshGameDisplayMode(),
      serverMismatchStore.refresh({ force: true })
    ])
  } finally {
    refreshingGame.value = false
  }
}

async function handleEmergencyStop() {
  const feedback = await globalActivity.triggerEmergencyStop()
  if (!feedback || feedback.busy) return
  if (feedback.level === 'error') ElMessage.error(feedback.message)
  else if (feedback.level === 'success') ElMessage.success(feedback.message)
  else ElMessage.info(feedback.message)
  activityPopoverVisible.value = false
}

const updateEntryActionPending = ref(false)
const applicationUpdate = useApplicationUpdateStore()
const { state: updateState } = storeToRefs(applicationUpdate)
const runUpdateEntryAction = createApplicationUpdateEntryActionRunner((pending) => {
  updateEntryActionPending.value = pending
})

const updateEntryVisible = computed(() => ['available', 'downloading', 'downloaded', 'installing'].includes(updateState.value.status))
const updateEntryDisabled = computed(() => (
  updateEntryActionPending.value || ['downloading', 'installing'].includes(updateState.value.status)
))
const updateEntryText = computed(() => ({
  available: `发现新版本 v${updateState.value.availableVersion}`,
  downloading: `下载中 ${Math.round(updateState.value.progress?.percent || 0)}%`,
  downloaded: '更新已就绪，点击安装',
  installing: '正在准备安装…'
})[updateState.value.status] || '')

async function handleUpdateEntry() {
  try {
    const result = await runUpdateEntryAction({
      state: updateState.value,
      update: applicationUpdate,
      confirm: confirmApplicationUpdate
    })
    if (result?.cancelled) return
    if (result?.stale) {
      ElMessage.info('可用更新已发生变化，请重新查看更新内容')
      return
    }
    if (result && !result.success && !result.busy) {
      ElMessage.error(result.state?.error || '更新操作失败')
    }
  } catch (error) {
    ElMessage.error(error?.message || '更新操作失败')
  }
}

function formatUpdateDate(value) {
  if (!value) return '未知'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN')
}

async function confirmApplicationUpdate(update) {
  const releaseNotes = update.releaseNotes || '本版本暂无更新说明'
  const message = h('div', { style: { textAlign: 'left' } }, [
    h('p', { style: { margin: '0 0 6px' } }, `目标版本：v${update.availableVersion || '未知'}`),
    h('p', { style: { margin: '0 0 12px', color: 'var(--text-secondary, #909399)' } }, `发布时间：${formatUpdateDate(update.releaseDate)}`),
    h('div', { style: { marginBottom: '6px', fontWeight: '600' } }, '更新内容'),
    h(ReleaseNotesContent, {
      source: releaseNotes,
      style: {
        margin: '0',
        maxHeight: '280px',
        overflow: 'auto',
        overflowWrap: 'anywhere'
      }
    })
  ])
  try {
    await ElMessageBox.confirm(message, '发现新版本', {
      confirmButtonText: update.status === 'downloaded' ? '重启并安装' : '下载更新',
      cancelButtonText: '暂不更新',
      closeOnClickModal: false,
      distinguishCancelAndClose: true,
      dangerouslyUseHTMLString: false
    })
    return true
  } catch (action) {
    if (action === 'cancel' || action === 'close') return false
    throw action
  }
}

async function toggleAlwaysOnTop() {
  isAlwaysOnTop.value = await electronApi.window.toggleAlwaysOnTop()
}

function minimizeWindow() {
  electronApi.window.minimize()
}

function maximizeWindow() {
  electronApi.window.maximize()
}

function closeWindow() {
  electronApi.window.close()
}

onMounted(async () => {
  isAlwaysOnTop.value = await electronApi.window.isAlwaysOnTop()
})
</script>

<style scoped lang="less">
.title-bar {
  height: 32px;
  flex: 0 0 32px;
  background-color: var(--nav-bg, #111419);
  display: flex;
  justify-content: space-between;
  align-items: center;
  -webkit-app-region: drag; /* Allow dragging */
  user-select: none;
  border-bottom: 1px solid var(--border-base, #3c3f41);
  color: var(--text-regular, #AEB4BD);
  box-shadow: inset 0 1px rgba(255, 255, 255, .025);

  .control-btn,
  .update-entry,
  .server-badge,
  .status-capsule {
    -webkit-app-region: no-drag;
  }
}

.title-content {
  display: flex;
  align-items: center;
  min-width: 0;
  padding-left: 10px;
  gap: 7px;

  .app-logo {
    width: 18px;
    height: 18px;
    display: block;
    object-fit: contain;
    flex-shrink: 0;
  }

  .app-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-primary, #F2EFE8);
    white-space: nowrap;
  }

  .server-badge {
    padding: 1px 7px;
    border-radius: 999px;
    border: 1px solid var(--border-base, #3c3f41);
    background: var(--surface-2, rgba(255, 255, 255, .06));
    color: var(--text-secondary, #AEB4BD);
    font: inherit;
    font-size: 11px;
    line-height: 16px;
    cursor: pointer;
    white-space: nowrap;
    transition: color .15s ease, background-color .15s ease, border-color .15s ease;

    &--international {
      border-color: color-mix(in srgb, var(--brand-color, #C5A46D) 45%, transparent);
      background: color-mix(in srgb, var(--brand-color, #C5A46D) 14%, transparent);
      color: var(--brand-color, #C5A46D);
    }

    &:hover {
      color: var(--text-primary, #fff);
      border-color: var(--brand-color, #C5A46D);
    }

    &:focus-visible { outline: 2px solid var(--brand-color, #C5A46D); outline-offset: 1px; }
  }

  .status-capsule {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 20px;
    padding: 0 8px;
    border: 1px solid var(--border-base, #3c3f41);
    border-radius: 999px;
    background: var(--surface-2, rgba(255, 255, 255, .04));
    color: var(--text-secondary, #9ea6b2);
    font: inherit;
    font-size: 11px;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    transition: color .15s ease, background-color .15s ease, border-color .15s ease;

    &:hover {
      color: var(--text-primary, #F2EFE8);
      border-color: var(--control-hover-border, var(--brand-color, #C5A46D));
      background: var(--surface-hover, rgba(255, 255, 255, .08));
    }

    &:focus-visible { outline: 2px solid var(--brand-color, #C5A46D); outline-offset: 1px; }
  }

  .capsule-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--text-secondary, #7F8792);
    flex-shrink: 0;
  }

  .game-capsule {
    &.is-success {
      border-color: color-mix(in srgb, var(--el-color-success, #6FAC7A) 38%, transparent);
      background: color-mix(in srgb, var(--el-color-success, #6FAC7A) 10%, transparent);
      color: var(--text-regular, #AEB4BD);

      .capsule-dot { background: var(--el-color-success, #6FAC7A); }
    }

    &.is-warning {
      border-color: color-mix(in srgb, var(--el-color-warning, #D29A50) 48%, transparent);
      background: color-mix(in srgb, var(--el-color-warning, #D29A50) 12%, transparent);
      color: var(--el-color-warning, #D29A50);

      .capsule-dot { background: var(--el-color-warning, #D29A50); }
    }
  }

  .activity-capsule {
    &.is-running {
      border-color: color-mix(in srgb, var(--el-color-success, #6FAC7A) 45%, transparent);
      background: color-mix(in srgb, var(--el-color-success, #6FAC7A) 12%, transparent);
      color: var(--text-primary, #F2EFE8);

      .capsule-dot {
        background: var(--el-color-success, #6FAC7A);
      }
    }
  }

  .capsule-dot.is-pulse {
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--el-color-success, #6FAC7A) 55%, transparent);
    animation: titlebar-pulse 2s ease-out infinite;
  }

  .capsule-kbd {
    padding: 0 4px;
    border: 1px solid var(--border-base, #3c3f41);
    border-radius: 3px;
    background: var(--surface-1, rgba(0, 0, 0, .2));
    color: inherit;
    font-family: var(--font-numeric, Consolas, monospace);
    font-size: 10px;
    line-height: 14px;
  }

  .update-entry {
    margin-left: 2px;
    padding: 2px 8px;
    border: 1px solid color-mix(in srgb, var(--brand-color, #C5A46D) 45%, transparent);
    border-radius: 999px;
    background: color-mix(in srgb, var(--brand-color, #C5A46D) 12%, transparent);
    color: var(--brand-color, #C5A46D);
    font: inherit;
    font-size: 11px;
    line-height: 16px;
    white-space: nowrap;
    cursor: pointer;
    transition: color .15s ease, background-color .15s ease, border-color .15s ease;

    &:hover:not(:disabled) {
      color: var(--text-primary, #fff);
      background: color-mix(in srgb, var(--brand-color, #C5A46D) 22%, transparent);
      border-color: var(--brand-color, #C5A46D);
    }

    &:focus-visible { outline: 2px solid var(--brand-color, #C5A46D); outline-offset: 1px; }
    &:disabled { cursor: default; opacity: .8; }
  }
}

.window-controls {
  display: flex;
  height: 100%;
  flex-shrink: 0;

  .control-btn {
    width: 44px;
    height: 100%;
    display: flex;
    justify-content: center;
    align-items: center;
    cursor: pointer;
    transition: color .15s ease, background-color .15s ease, transform .15s ease;
    font-size: 14px;

    &:hover {
      background-color: var(--surface-hover, rgba(255, 255, 255, .08));
      color: var(--text-primary, #fff);
    }

    &:active { transform: translateY(1px); background: var(--surface-2, rgba(255, 255, 255, .05)); }
    &:focus-visible { outline: 2px solid var(--brand-color); outline-offset: -2px; }

    &.active {
      color: var(--brand-color, #C5A46D);
      background-color: color-mix(in srgb, var(--brand-color, #C5A46D) 13%, transparent);

      .pin-icon {
        transform: rotate(0);
      }
    }

    &.close-btn:hover {
      background-color: var(--danger-color, #D56C68);
      color: white;
    }

    .pin-icon {
      width: 15px;
      height: 15px;
      transform: rotate(-35deg);
      transition: transform .15s ease;
    }
  }
}

.search-trigger,
.theme-toggle {
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  -webkit-app-region: no-drag;
}

.popover-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;

  strong {
    font-size: 13px;
    color: var(--text-primary);
  }
}

.popover-detail {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-regular);
}

.popover-meta {
  display: grid;
  gap: 6px;
  margin: 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--surface-2, var(--el-fill-color-light));
  border: 1px solid var(--border-lighter, var(--border-base));

  > div {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-width: 0;
  }

  dt {
    font-size: 11px;
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  dd {
    margin: 0;
    font-size: 12px;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.popover-hint,
.popover-empty {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.45;
}

.popover-empty {
  padding: 10px 8px;
  text-align: center;
  border-radius: 6px;
  background: var(--surface-2, var(--el-fill-color-light));
}

.popover-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.emergency-stop-btn {
  width: 100%;
}

.task-list {
  display: grid;
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
}

.task-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  border: 1px solid var(--border-lighter, var(--border-base));
  border-radius: 6px;
  background: var(--surface-2, var(--el-fill-color-light));
  color: var(--text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color .15s ease, background-color .15s ease;

  &:hover {
    border-color: var(--brand-color);
    background: var(--surface-hover, var(--el-fill-color));
  }
}

.task-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--el-color-success);
  flex-shrink: 0;

  &.is-input {
    background: var(--brand-color);
  }
}

.task-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;

  strong {
    font-size: 12px;
    line-height: 1.3;
  }

  small {
    font-size: 11px;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.task-arrow {
  color: var(--text-secondary);
  flex-shrink: 0;
}

.popover-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--border-lighter, var(--border-base));
  font-size: 11px;
  color: var(--text-secondary);
}

.inline-kbd {
  padding: 1px 5px;
  border: 1px solid var(--border-base);
  border-radius: 3px;
  background: var(--surface-2, var(--el-fill-color-light));
  font-family: var(--font-numeric, Consolas, monospace);
  font-size: 10px;
  color: var(--text-primary);
}

.popover-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--brand-color);
  font: inherit;
  font-size: 11px;
  cursor: pointer;

  &:hover { text-decoration: underline; }
}

@keyframes titlebar-pulse {
  0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--el-color-success, #6FAC7A) 55%, transparent); }
  70% { box-shadow: 0 0 0 5px transparent; }
  100% { box-shadow: 0 0 0 0 transparent; }
}

@media (prefers-reduced-motion: reduce) {
  .capsule-dot.is-pulse { animation: none; }
}
</style>
