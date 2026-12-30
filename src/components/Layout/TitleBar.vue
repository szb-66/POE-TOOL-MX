<template>
  <div class="title-bar">
    <div class="title-content">
      <img :src="appLogo" alt="" class="app-logo" />
      <span class="app-title">流放助手</span>
      <span
        v-if="currentVersionIsPrerelease"
        class="beta-badge"
        :title="`当前正在运行测试版 v${currentDisplayVersion}`"
      >Beta</span>
      <button
        class="server-badge"
        :class="`server-badge--${currentServer.id}`"
        type="button"
        :title="`当前为${currentServer.label}模式，点击切换区服`"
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
            <el-button size="small" :icon="Refresh" :loading="refreshingGame" :disabled="serverMismatchStore.switching" @click="refreshGameDetection">
              刷新检测
            </el-button>
            <el-button
              v-if="gameConnection.action === 'switch-server' && serverMismatchStore.detectedServerId"
              size="small"
              type="primary"
              :loading="serverMismatchStore.switching"
              @click="handleSwitchToDetectedServer"
            >
              {{ gameConnection.actionLabel }}
            </el-button>
            <el-button v-else size="small" type="primary" plain @click="gameConnection.action === 'switch-server' ? openServerSettings() : goToRoute(gameConnection.actionRoute)">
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
            :title="hasActiveTasks ? `当前运行中 ${activeTaskCount} 项任务（点击查看详情）` : '当前全部待命（点击查看详情）'"
          >
            <span class="capsule-dot" :class="{ 'is-pulse': hasActiveTasks }" />
            <span class="capsule-text">
              {{ hasActiveTasks ? `运行中 ${activeTaskCount} 项` : '全部待命' }}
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
            <el-button link type="primary" size="small" class="popover-link" @click="goToRoute(settingsRoute('general'))">修改急停键</el-button>
          </div>
        </div>
      </el-popover>

      <el-popover
        v-if="shortcutConflicts.length > 0"
        v-model:visible="shortcutConflictPopoverVisible"
        trigger="click"
        placement="bottom-start"
        :width="320"
        popper-class="titlebar-status-popover"
      >
        <template #reference>
          <button
            class="status-capsule shortcut-conflict-capsule"
            type="button"
            data-testid="titlebar-shortcut-conflict-capsule"
            :title="`检测到 ${shortcutConflicts.length} 项热键冲突（点击处理）`"
          >
            <span class="capsule-dot is-danger" />
            <span class="capsule-text">热键冲突 {{ shortcutConflicts.length }}</span>
          </button>
        </template>

        <div class="popover-panel">
          <div class="popover-head">
            <strong>热键注册冲突</strong>
            <span class="conflict-count-badge">{{ shortcutConflicts.length }} 项</span>
          </div>

          <div class="conflict-list">
            <div
              v-for="item in shortcutConflicts"
              :key="`${item.key}-${item.accelerator}`"
              class="conflict-row"
            >
              <div class="conflict-copy">
                <div class="conflict-title-line">
                  <strong>{{ item.label }}</strong>
                  <kbd class="inline-kbd">{{ item.accelerator }}</kbd>
                </div>
                <small>{{ formatConflictReason(item.reason) }}</small>
              </div>
              <el-button
                v-if="item.key"
                size="small"
                type="primary"
                plain
                class="conflict-replace-btn"
                :loading="replacingShortcutKey === item.key"
                :disabled="Boolean(replacingShortcutKey && replacingShortcutKey !== item.key)"
                @click="handleQuickReplaceShortcut(item)"
              >一键换键</el-button>
            </div>
          </div>

          <div class="popover-footer">
            <span>可自动换为低冲突备选键</span>
            <el-button link type="primary" size="small" class="popover-link" @click="goToShortcutSettings">前往快捷键设置</el-button>
          </div>
        </div>
      </el-popover>

      <button
        v-if="updateEntryVisible"
        class="update-entry"
        :class="`is-${updateEntryTone}`"
        type="button"
        :disabled="updateEntryDisabled"
        :title="updateEntryTooltip"
        @click="handleUpdateEntry"
      >
        <span class="update-entry-dot" aria-hidden="true" />
        <span class="update-entry-text">{{ updateEntryText }}</span>
        <span v-if="availableVersionIsPrerelease" class="update-entry-beta">Beta</span>
      </button>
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
      <button
        class="control-btn"
        :class="{ active: isAlwaysOnTop }"
        type="button"
        :title="isAlwaysOnTop ? '取消置顶' : '置顶'"
        :aria-label="isAlwaysOnTop ? '取消置顶' : '置顶'"
        :aria-pressed="isAlwaysOnTop"
        @click="toggleAlwaysOnTop"
      >
        <el-icon class="pin-icon"><PinIcon :pinned="isAlwaysOnTop" /></el-icon>
      </button>
      <button class="control-btn" type="button" title="最小化" aria-label="最小化" @click="minimizeWindow">
        <el-icon><Minus /></el-icon>
      </button>
      <button
        class="control-btn"
        type="button"
        :title="isMaximized ? '还原' : '最大化'"
        :aria-label="isMaximized ? '还原' : '最大化'"
        @click="maximizeWindow"
      >
        <el-icon><FullScreen /></el-icon>
      </button>
      <button class="control-btn close-btn" type="button" title="关闭" aria-label="关闭" @click="closeWindow">
        <el-icon><Close /></el-icon>
      </button>
    </div>
  </div>
</template>

<script setup>
import { computed, h, ref, onMounted } from 'vue'
import { storeToRefs } from 'pinia'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowRight, Close, FullScreen, Minus, Moon, Refresh, Search, Sunny } from '@element-plus/icons-vue'
import PinIcon from '@/components/common/PinIcon.vue'
import { useTheme } from '../../theme/useTheme'
import { useMainWindowChrome } from '../../theme/mainWindowChrome'
import { electronApi } from '@/api/electron'
import { currentServer } from '@/utils/serverContext.js'
import { settingsRoute } from '@/router/settingsNavigation'
import { useApplicationUpdateStore } from '@/stores/applicationUpdate'
import { useGlobalActivityStore } from '@/stores/globalActivity'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { useServerMismatchStore } from '@/stores/serverMismatch'
import { useScriptStore } from '@/stores/script'
import { useCombatStore } from '@/stores/combat'
import { useMapMechanicRollerStore } from '@/stores/mapMechanicRoller'
import { useBagStore } from '@/stores/bag'
import { useStashPickupStore } from '@/stores/stashPickup'
import { useJunfengStore } from '@/stores/junfeng'
import { useBestiaryStore } from '@/stores/bestiary'
import { useMapTrackerStore } from '@/stores/mapTracker'
import { usePriceCheckStore } from '@/stores/priceCheck'
import { useChaosRecipeStore } from '@/stores/chaosRecipe'
import { useFaustusStore } from '@/domains/faustus/faustusStore'
import { useSanctumStore } from '@/domains/sanctum/sanctumStore'
import { usePobAdvisorStore } from '@/domains/pobAdvisor/advisorStore'
import { createApplicationUpdateEntryActionRunner } from '@/utils/applicationUpdateAction'
import { replaceConflictingShortcutWithSafeAlternative } from '@/utils/scriptService'
import ReleaseNotesContent from '@/components/common/ReleaseNotesContent.vue'
import appLogo from '@/assets/images/LOGO-dark.png'
import packageConfig from '../../../package.json'
import { isPrereleaseVersion } from '../../../shared/semver.js'

const { resolvedTheme, toggleTheme } = useTheme()
const { isMaximized } = useMainWindowChrome()
const router = useRouter()
const isAlwaysOnTop = ref(false)
const gamePopoverVisible = ref(false)
const activityPopoverVisible = ref(false)
const shortcutConflictPopoverVisible = ref(false)
const replacingShortcutKey = ref('')
const refreshingGame = ref(false)

const settingsStore = useSettingsStore()
const serverMismatchStore = useServerMismatchStore()
const globalActivity = useGlobalActivityStore()
globalActivity.bindSources({
  settings: settingsStore,
  serverMismatch: serverMismatchStore,
  script: useScriptStore(),
  combat: useCombatStore(),
  mapMechanicRoller: useMapMechanicRollerStore(),
  bag: useBagStore(),
  stashPickup: useStashPickupStore(),
  junfeng: useJunfengStore(),
  bestiary: useBestiaryStore(),
  mapTracker: useMapTrackerStore(),
  priceCheck: usePriceCheckStore(),
  chaosRecipe: useChaosRecipeStore(),
  faustus: useFaustusStore(),
  sanctum: useSanctumStore(),
  pobAdvisor: usePobAdvisorStore()
})

const {
  gameConnection,
  activeTasks,
  activeTaskCount,
  hasActiveTasks,
  emergencyStopShortcut,
  emergencyStopping
} = storeToRefs(globalActivity)

const shortcutConflicts = computed(() => settingsStore.shortcutConflicts || [])

function formatConflictReason(reason) {
  if (reason === 'invalid') return '格式无效'
  if (reason === 'elevated_unavailable') return '高权限热键不可用'
  return '被其他程序占用'
}

function goToShortcutSettings() {
  shortcutConflictPopoverVisible.value = false
  void router.push({ ...settingsRoute('general'), query: { tab: 'general', section: 'shortcuts' } })
}

async function handleQuickReplaceShortcut(item) {
  if (!item?.key || replacingShortcutKey.value) return
  replacingShortcutKey.value = item.key
  try {
    const result = await replaceConflictingShortcutWithSafeAlternative(item.key, {
      failedAccelerators: item.accelerator ? [item.accelerator] : []
    })
    if (result?.success) {
      ElMessage.success(`${result.label}已换为 ${result.accelerator}`)
      if (shortcutConflicts.value.length === 0) {
        shortcutConflictPopoverVisible.value = false
      }
    } else {
      ElMessage.warning(result?.error || '备选快捷键均被占用，请手动录入')
    }
  } catch (error) {
    ElMessage.error(error?.message || '一键换键失败')
  } finally {
    replacingShortcutKey.value = ''
  }
}

function openServerSettings() {
  gamePopoverVisible.value = false
  window.dispatchEvent(new CustomEvent('exile-open-onboarding'))
}

async function handleSwitchToDetectedServer() {
  const result = await serverMismatchStore.switchToDetectedServer()
  if (result && !result.success) {
    ElMessage.error(result.error || '切换服务器模式失败')
  }
}

function openCommandPalette() {
  window.dispatchEvent(new CustomEvent('exile-open-command-palette'))
}

function goToRoute(target) {
  gamePopoverVisible.value = false
  activityPopoverVisible.value = false
  shortcutConflictPopoverVisible.value = false
  if (target) void router.push(target)
}

async function refreshGameDetection() {
  if (refreshingGame.value) return
  refreshingGame.value = true
  try {
    // 先强制失效 15s 缓存并同步窗口/DPI/显示模式/诊断结果，再复用最新区服状态，消除并发顺序竞态
    const response = settingsStore.dpiMode === 'auto'
      ? await settingsStore.refreshDpiScale({ force: true })
      : await settingsStore.refreshGameDisplayMode({ force: true })
    const raw = response?.result ?? response
    if (raw?.serverMismatch) {
      serverMismatchStore.applyStatus(raw.serverMismatch)
    } else {
      await serverMismatchStore.refresh({ force: true })
    }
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
const currentDisplayVersion = computed(() => updateState.value.currentVersion || packageConfig.version || '')
const currentVersionIsPrerelease = computed(() => (
  Boolean(updateState.value.currentIsPrerelease) || isPrereleaseVersion(currentDisplayVersion.value)
))
const availableVersionIsPrerelease = computed(() => (
  Boolean(updateState.value.availableIsPrerelease) || isPrereleaseVersion(updateState.value.availableVersion)
))
const runUpdateEntryAction = createApplicationUpdateEntryActionRunner((pending) => {
  updateEntryActionPending.value = pending
})

const updateEntryVisible = computed(() => ['available', 'downloading', 'downloaded', 'installing'].includes(updateState.value.status))
const updateEntryDisabled = computed(() => (
  updateEntryActionPending.value || ['downloading', 'installing'].includes(updateState.value.status)
))
const updateEntryTone = computed(() => ({
  available: 'available',
  downloading: 'progress',
  downloaded: 'ready',
  installing: 'progress'
})[updateState.value.status] || 'available')
const updateEntryText = computed(() => ({
  available: `发现新版本 v${updateState.value.availableVersion}`,
  downloading: `下载中 ${Math.round(updateState.value.progress?.percent || 0)}%`,
  downloaded: '更新已就绪，点击安装',
  installing: '正在准备安装…'
})[updateState.value.status] || '')
const updateEntryTooltip = computed(() => {
  if (updateState.value.status === 'available') {
    return `发现新版本 v${updateState.value.availableVersion}（点击查看更新内容并决定是否下载）`
  }
  if (updateState.value.status === 'downloaded') {
    return `新版本 v${updateState.value.availableVersion} 已下载完成，点击重启并安装`
  }
  return updateEntryText.value
})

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
  const isBetaUpdate = Boolean(update.availableIsPrerelease) || isPrereleaseVersion(update.availableVersion)
  const message = h('div', { style: { textAlign: 'left' } }, [
    h('p', { style: { margin: '0 0 6px' } }, `目标版本：v${update.availableVersion || '未知'}${isBetaUpdate ? '（测试版）' : ''}`),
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
  background-color: var(--nav-bg);
  display: flex;
  justify-content: space-between;
  align-items: center;
  -webkit-app-region: drag; /* Allow dragging */
  user-select: none;
  border-bottom: 1px solid var(--border-base);
  color: var(--text-regular);
  box-shadow: inset 0 1px color-mix(in srgb, var(--text-primary) 4%, transparent);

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
    color: var(--text-primary);
    white-space: nowrap;
  }

  .beta-badge {
    display: inline-flex;
    align-items: center;
    height: 16px;
    padding: 0 5px;
    border-radius: 4px;
    border: 1px solid color-mix(in srgb, var(--el-color-warning) 42%, transparent);
    background: color-mix(in srgb, var(--el-color-warning) 10%, transparent);
    color: var(--el-color-warning);
    font-size: 10px;
    font-weight: 600;
    line-height: 1;
    letter-spacing: 0.02em;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .server-badge {
    padding: 1px 7px;
    border-radius: 999px;
    border: 1px solid var(--border-base);
    background: var(--surface-2);
    color: var(--text-secondary);
    font: inherit;
    font-size: 11px;
    line-height: 16px;
    cursor: pointer;
    white-space: nowrap;
    transition: color .15s ease, background-color .15s ease, border-color .15s ease;

    &--international {
      border-color: color-mix(in srgb, var(--brand-color) 45%, transparent);
      background: color-mix(in srgb, var(--brand-color) 14%, transparent);
      color: var(--brand-color);
    }

    &:hover {
      color: var(--text-primary);
      border-color: var(--brand-color);
    }

    &:focus-visible { outline: 2px solid var(--brand-color); outline-offset: 1px; }
  }

  .status-capsule {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 20px;
    padding: 0 8px;
    border: 1px solid var(--border-base);
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--text-secondary);
    font: inherit;
    font-size: 11px;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    transition: color .15s ease, background-color .15s ease, border-color .15s ease;

    &:hover {
      color: var(--text-primary);
      border-color: var(--control-hover-border);
      background: var(--surface-hover);
    }

    &:focus-visible { outline: 2px solid var(--brand-color); outline-offset: 1px; }
  }

  .capsule-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--text-secondary);
    flex-shrink: 0;
  }

  .game-capsule {
    &.is-success {
      border-color: color-mix(in srgb, var(--el-color-success) 38%, transparent);
      background: color-mix(in srgb, var(--el-color-success) 10%, transparent);
      color: var(--text-regular);

      .capsule-dot { background: var(--el-color-success); }
    }

    &.is-warning {
      border-color: color-mix(in srgb, var(--el-color-warning) 48%, transparent);
      background: color-mix(in srgb, var(--el-color-warning) 12%, transparent);
      color: var(--el-color-warning);

      .capsule-dot { background: var(--el-color-warning); }
    }
  }

  .activity-capsule {
    &.is-running {
      border-color: color-mix(in srgb, var(--el-color-success) 45%, transparent);
      background: color-mix(in srgb, var(--el-color-success) 12%, transparent);
      color: var(--text-primary);

      .capsule-dot {
        background: var(--el-color-success);
      }
    }
  }

  .shortcut-conflict-capsule {
    color: var(--text-primary);

    .capsule-dot.is-danger {
      background: var(--el-color-danger);
    }
  }

  .capsule-dot.is-pulse {
    position: relative;

    &::after {
      content: '';
      position: absolute;
      inset: 0;
      border-radius: 50%;
      background: color-mix(in srgb, var(--el-color-success) 55%, transparent);
      pointer-events: none;
      will-change: transform, opacity;
      animation: titlebar-pulse 2s ease-out infinite;
    }
  }

  .update-entry {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 20px;
    max-width: 200px;
    min-width: 0;
    margin-left: 2px;
    padding: 0 8px;
    border: 1px solid var(--border-base);
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--text-regular);
    font: inherit;
    font-size: 11px;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    transition: color .15s ease, background-color .15s ease, border-color .15s ease;

    .update-entry-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--brand-color);
      flex-shrink: 0;
    }

    .update-entry-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .update-entry-beta {
      display: inline-flex;
      align-items: center;
      height: 14px;
      padding: 0 4px;
      border-radius: 3px;
      border: 1px solid color-mix(in srgb, var(--el-color-warning) 42%, transparent);
      background: color-mix(in srgb, var(--el-color-warning) 10%, transparent);
      color: var(--el-color-warning);
      font-size: 10px;
      font-weight: 600;
      line-height: 1;
      flex-shrink: 0;
    }

    &.is-available {
      border-color: color-mix(in srgb, var(--brand-color) 42%, var(--border-base));
      color: var(--text-primary);

      .update-entry-dot { background: var(--brand-color); }
    }

    &.is-ready {
      border-color: color-mix(in srgb, var(--el-color-success) 45%, var(--border-base));
      color: var(--text-primary);

      .update-entry-dot { background: var(--el-color-success); }
    }

    &.is-progress {
      color: var(--text-secondary);

      .update-entry-dot { background: var(--brand-color); }
    }

    &:hover:not(:disabled) {
      color: var(--text-primary);
      background: var(--surface-hover);
      border-color: var(--brand-color);
    }

    &.is-ready:hover:not(:disabled) {
      border-color: var(--el-color-success);
    }

    &:focus-visible { outline: 2px solid var(--brand-color); outline-offset: 1px; }
    &:disabled { cursor: default; opacity: .82; }
  }
}

.window-controls {
  display: flex;
  height: 100%;
  flex-shrink: 0;

  .control-btn {
    width: 44px;
    height: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    display: flex;
    justify-content: center;
    align-items: center;
    cursor: pointer;
    transition: color .15s ease, background-color .15s ease, transform .15s ease;
    font-size: 14px;

    &:hover {
      background-color: var(--surface-hover);
      color: var(--text-primary);
    }

    &:active { transform: translateY(1px); background: var(--surface-2); }
    &:focus-visible { outline: 2px solid var(--brand-color); outline-offset: -2px; }

    &.active {
      color: var(--brand-color);
      background-color: color-mix(in srgb, var(--brand-color) 13%, transparent);

      .pin-icon {
        transform: rotate(0deg);
      }
    }

    &.close-btn:hover {
      background-color: var(--danger-color);
      color: var(--brand-on-color);
    }

    .pin-icon {
      transform: rotate(45deg);
      transition: transform .15s ease;
    }
  }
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

.conflict-count-badge {
  font-size: 11px;
  font-weight: 600;
  color: var(--el-color-danger);
}

.conflict-list {
  display: grid;
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
}

.conflict-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border: 1px solid var(--border-lighter, var(--border-base));
  border-radius: 6px;
  background: var(--surface-2, var(--el-fill-color-light));
}

.conflict-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;

  small {
    font-size: 11px;
    color: var(--text-secondary);
  }
}

.conflict-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;

  strong {
    font-size: 12px;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.conflict-replace-btn {
  flex: 0 0 auto;
}

.popover-link {
  padding: 0;
  font-size: 11px;
}

@keyframes titlebar-pulse {
  0% {
    transform: scale(1);
    opacity: 1;
  }
  70% {
    transform: scale(2.67);
    opacity: 0;
  }
  100% {
    transform: scale(2.67);
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .capsule-dot.is-pulse::after {
    animation: none;
    opacity: 0;
  }
}
</style>
