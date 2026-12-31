<template>
  <div class="settings-tab-panel settings-panel settings-panel--system">
    <!-- 应用更新 -->
    <div class="settings-section-anchor" data-setting-section="updates">
      <div class="section-header">
        <h3 class="section-title">应用更新</h3>
      </div>
      <el-card class="section-card">
        <el-form label-width="120px" label-position="left">
          <el-form-item label="下载源">
            <div class="update-settings">
              <el-radio-group :model-value="settingsStore.updateSource" :disabled="updateBusy" @change="handleUpdateSourceChange">
                <el-radio-button value="cnb">CNB（国内推荐）</el-radio-button>
                <el-radio-button value="github">GitHub Release</el-radio-button>
              </el-radio-group>
              <span class="hint-text">下载失败时可切换来源重试。</span>
            </div>
          </el-form-item>
          <el-form-item>
            <template #label>
              <span class="label-with-help">
                <span>更新通道</span>
                <el-tooltip
                  placement="top"
                  effect="dark"
                  content="测试版可抢先体验新功能；切回稳定版后将保留当前版本，等待下一个更高的正式版自动合流。"
                >
                  <el-icon class="help-icon" tabindex="0" aria-label="更新通道说明">
                    <QuestionFilled />
                  </el-icon>
                </el-tooltip>
              </span>
            </template>
            <div class="update-settings">
              <el-radio-group :model-value="settingsStore.updateChannel" :disabled="updateBusy" @change="handleUpdateChannelChange">
                <el-radio-button value="stable">稳定版</el-radio-button>
                <el-radio-button value="beta">测试版</el-radio-button>
              </el-radio-group>
            </div>
          </el-form-item>
          <el-form-item label="自动下载">
            <div class="update-settings">
              <el-checkbox
                :model-value="settingsStore.updateAutoDownload"
                :disabled="updateState.status === 'installing'"
                @change="handleUpdateAutoDownloadChange"
              >有新版本时自动下载</el-checkbox>
            </div>
          </el-form-item>
          <el-form-item label="版本状态">
            <div class="update-settings">
              <div class="update-version-row">
                <el-tag>当前 v{{ updateState.currentVersion || '未知' }}</el-tag>
                <span v-if="currentVersionIsPrerelease" class="beta-pill">Beta</span>
                <el-tag v-if="updateState.availableVersion" type="success">可用 v{{ updateState.availableVersion }}</el-tag>
                <span v-if="availableVersionIsPrerelease" class="beta-pill">Beta</span>
                <span>{{ updateStatusText }}</span>
              </div>
              <span v-if="updateState.releaseDate" class="hint-text">发布时间：{{ formatUpdateDate(updateState.releaseDate) }}</span>
              <el-alert
                v-if="!updateState.supported"
                title="开发版不连接真实更新源，请使用模拟 updater 运行测试。"
                type="info"
                :closable="false"
                show-icon
              />
              <el-alert
                v-if="updateState.error"
                :title="updateState.error"
                type="error"
                :closable="false"
                show-icon
              />
              <el-progress
                v-if="updateState.status === 'downloading' || updateState.status === 'downloaded'"
                :percentage="Math.round(updateState.progress?.percent || 0)"
                :status="updateState.status === 'downloaded' ? 'success' : undefined"
              />
              <span v-if="updateState.status === 'downloading'" class="hint-text">
                {{ formatUpdateBytes(updateState.progress?.transferred) }} / {{ formatUpdateBytes(updateState.progress?.total) }}
              </span>
              <div class="update-actions">
                <el-button
                  :loading="updateState.status === 'checking'"
                  :disabled="!updateState.supported || updateBusy"
                  @click="handleCheckUpdate"
                >立即检查</el-button>
                <el-button
                  v-if="updateState.status === 'available'"
                  type="primary"
                  @click="handleDownloadUpdate"
                >下载更新</el-button>
                <el-button
                  v-if="updateState.status === 'downloaded'"
                  type="success"
                  @click="handleInstallUpdate"
                >立即安装</el-button>
              </div>
            </div>
          </el-form-item>
          <el-form-item v-if="updateState.releaseNotes" label="发布说明">
            <ReleaseNotesContent class="update-release-notes" :source="updateState.releaseNotes" />
          </el-form-item>
        </el-form>
      </el-card>
    </div>

    <!-- 物品分析规则热更新 -->
    <div class="settings-section-anchor" data-setting-section="analysis-rules">
      <div class="section-header">
        <h3 class="section-title">物品分析规则热更新</h3>
      </div>
      <AnalysisRulesStatusCard />
    </div>

    <!-- 游戏日志联动 -->
    <div class="settings-section-anchor" data-setting-section="client-logs">
      <div class="section-header">
        <h3 class="section-title">游戏日志联动（地图追踪与安全区自动暂停）</h3>
      </div>
      <el-card class="section-card">
        <el-form label-width="120px" label-position="left">
          <el-form-item label="启用联动">
            <div class="update-settings">
              <div class="client-log-switch-row">
                <el-switch :model-value="clientEvents.enabled" @change="handleClientEventsEnabled" />
                <el-tag :type="clientEvents.state === 'started' ? 'success' : clientEvents.state === 'error' ? 'danger' : 'info'">{{ clientEventStateText }}</el-tag>
                <el-tag>{{ clientGameStateText }}</el-tag>
              </div>
              <span class="hint-text">开启后只读取游戏新增日志，用于地图追踪自动计时与掉落归属，以及进入城镇或藏身处时自动暂停战斗辅助。</span>
              <span v-if="clientEvents.error" class="hint-text client-log-error">{{ clientEvents.error }}</span>
            </div>
          </el-form-item>
          <el-form-item label="日志路径">
            <div class="client-log-path-row">
              <span class="hint-text client-log-path" :title="clientEvents.logPath">{{ clientEvents.logPath || '尚未自动检测到 Client.txt' }}</span>
              <el-button size="small" @click="handleSelectClientLog">选择 Client.txt</el-button>
            </div>
          </el-form-item>
        </el-form>
        <el-collapse v-model="clientLogAdvancedPanels" class="client-log-collapse">
          <el-collapse-item name="recent-events" title="高级：查看最近日志事件">
            <el-table :data="clientEvents.events" max-height="240" empty-text="尚无新增事件" style="width:100%">
              <el-table-column prop="sequence" label="#" width="60" />
              <el-table-column prop="receivedAt" label="接收时间" width="190" />
              <el-table-column label="事件">
                <template #default="scope">{{ formatClientEvent(scope.row) }}</template>
              </el-table-column>
            </el-table>
          </el-collapse-item>
        </el-collapse>
      </el-card>
    </div>

    <!-- 系统设置 -->
    <div class="section-header">
      <h3 class="section-title">系统设置</h3>
    </div>
    <el-card class="section-card">
      <el-form label-width="120px" label-position="left">
        <div class="settings-section-anchor settings-subsection-anchor" data-setting-section="window-behavior">
          <el-form-item label="关闭主窗口时">
            <div class="update-settings">
              <el-radio-group :model-value="settingsStore.windowCloseBehavior" @change="handleWindowCloseBehaviorChange">
                <el-radio-button value="exit">彻底退出</el-radio-button>
                <el-radio-button value="tray">最小化到系统托盘</el-radio-button>
              </el-radio-group>
              <span class="hint-text">最小化到托盘后，后台快捷键、自动化和游戏浮窗会继续运行；单击托盘图标可恢复主窗口。</span>
            </div>
          </el-form-item>
          <el-form-item label="游戏窗口名称">
            <GameWindowTitleSettings />
          </el-form-item>
        </div>
        <div class="settings-section-anchor settings-subsection-anchor" data-setting-section="dpi">
          <el-form-item label="屏幕DPI缩放">
            <div class="dpi-settings">
              <el-radio-group :model-value="settingsStore.dpiMode" @change="handleDpiModeChange">
                <el-radio-button value="auto">自动识别</el-radio-button>
                <el-radio-button value="manual">手动设置</el-radio-button>
              </el-radio-group>
              <div v-if="settingsStore.dpiMode === 'auto'" class="dpi-input">
                <el-tag :type="settingsStore.dpiDetectionStatus === 'success' ? 'success' : 'info'">
                  {{ Math.round(settingsStore.dpiScale * 100) }}% · {{ getDpiSourceText() }}
                </el-tag>
                <el-button
                  :icon="Refresh"
                  :loading="settingsStore.dpiDetectionStatus === 'detecting'"
                  @click="handleRefreshDpi"
                >重新识别</el-button>
              </div>
              <div v-else class="dpi-input">
                <el-input-number
                  :model-value="settingsStore.manualDpiScale || 1.0"
                  :min="1.0"
                  :max="3.0"
                  :step="0.25"
                  :precision="2"
                  controls-position="right"
                  style="width: 120px"
                  @change="handleDpiScaleChange"
                />
                <span class="hint-text">例如 Windows 150% 缩放填写 1.5</span>
              </div>
              <span v-if="settingsStore.dpiMode === 'auto'" class="hint-text">
                {{ getDpiStatusText() }}
              </span>
            </div>
          </el-form-item>
        </div>
        <el-form-item label="调试模式">
          <div class="dpi-input">
            <el-switch
              :model-value="settingsStore.debugMode"
              active-text="显示控制台"
              inactive-text="关闭"
              @change="handleDebugModeChange"
            />
            <span class="hint-text">显示应用的 Chromium DevTools Console 调试面板</span>
          </div>
        </el-form-item>
      </el-form>
    </el-card>

    <div class="settings-section-anchor" data-setting-section="config-transfer">
      <div class="section-header">
        <h3 class="section-title">配置迁移</h3>
      </div>
      <el-card class="section-card config-transfer-section-card">
        <ConfigTransferCard />
      </el-card>
    </div>

    <!-- 危险操作 -->
    <div class="settings-section-anchor" data-setting-section="danger-zone">
      <div class="section-header">
        <h3 class="section-title section-title--danger">危险操作</h3>
      </div>
      <el-card class="section-card danger-zone-card">
        <div class="danger-zone-row">
          <div class="danger-zone-copy">
            <strong class="danger-zone-title">重置所有设置</strong>
            <span class="hint-text">将清空设备相关坐标、界面识别区域和普通快捷键并恢复默认配置（紧急停止快捷键会重新注册），不影响已保存的构筑与制作预设；操作不可恢复。</span>
          </div>
          <el-button type="danger" plain :icon="Refresh" @click="emit('reset-all')">
            重置所有设置
          </el-button>
        </div>
      </el-card>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
import { storeToRefs } from 'pinia'
import { QuestionFilled, Refresh } from '@element-plus/icons-vue'
import ReleaseNotesContent from '@/components/common/ReleaseNotesContent.vue'
import AnalysisRulesStatusCard from '@/components/common/AnalysisRulesStatusCard.vue'
import GameWindowTitleSettings from '../GameWindowTitleSettings.vue'
import ConfigTransferCard from '../configTransfer/ConfigTransferCard.vue'
import { useSettingsStore } from '../settingsStore'
import { useServerMismatchStore } from '@/stores/serverMismatch'
import { useApplicationUpdateStore } from '@/stores/applicationUpdate'
import { electronApi } from '@/api/electron'
import { mapLabel } from '../../../../shared/mapTrackerLabels.js'
import { classifyArea } from '../../../../shared/mapTrackerAreaCatalog.js'
import { isPrereleaseVersion } from '../../../../shared/semver.js'

const emit = defineEmits(['reset-all'])

const settingsStore = useSettingsStore()
const serverMismatchStore = useServerMismatchStore()
const applicationUpdate = useApplicationUpdateStore()
const { state: updateState, busy: updateBusy } = storeToRefs(applicationUpdate)

const clientEvents = ref({ enabled: false, logPath: '', state: 'stopped', error: '', events: [] })
const clientLogAdvancedPanels = ref([])
let disposeClientEvents = null
let unmounted = false

const clientEventStateText = computed(() => ({
  started: '监听中',
  waiting: '等待文件',
  resyncing: '正在重新同步',
  stopped: '已停止',
  error: '读取错误'
})[clientEvents.value.state] || '未知')

const clientGameStateText = computed(() => ({
  'in-game': '游戏已进入区域',
  loading: '游戏加载中',
  disconnected: '游戏已断开',
  unknown: '游戏状态未知'
})[clientEvents.value.gameState] || '游戏状态未知')

const updateStatusText = computed(() => ({
  idle: '等待检查',
  checking: '正在检查更新…',
  available: '发现新版本',
  'not-available': '当前已是最新版本',
  downloading: '正在下载更新…',
  downloaded: '更新已就绪，等待安装',
  installing: '正在准备静默安装…',
  error: '更新操作失败'
})[updateState.value.status] || '等待检查')

const currentVersionIsPrerelease = computed(() => (
  Boolean(updateState.value.currentIsPrerelease) || isPrereleaseVersion(updateState.value.currentVersion)
))
const availableVersionIsPrerelease = computed(() => (
  Boolean(updateState.value.availableIsPrerelease) || isPrereleaseVersion(updateState.value.availableVersion)
))

onMounted(async () => {
  disposeClientEvents = electronApi.clientEvents.onSnapshot((snapshot) => {
    if (!unmounted) clientEvents.value = snapshot
  })
  const response = await electronApi.clientEvents.getStatus()
  if (!unmounted && response?.success) clientEvents.value = response.data
})

onBeforeUnmount(() => {
  unmounted = true
  disposeClientEvents?.()
  disposeClientEvents = null
})

async function handleClientEventsEnabled(enabled) {
  const result = await electronApi.clientEvents.updateSettings({ enabled })
  if (result?.success) clientEvents.value = result.data
  else ElMessage.error(result?.error?.message || '事件中心设置失败')
}

async function handleSelectClientLog() {
  const result = await electronApi.clientEvents.selectLogFile()
  if (result?.success) clientEvents.value = result.data
  else ElMessage.error(result?.error?.message || '选择 Client.txt 失败')
}

function formatClientEvent(event) {
  if (event.type === 'game-state') {
    return ({ 'in-game': '游戏已进入区域', loading: '游戏加载中', disconnected: '游戏已断开', unknown: '游戏状态未知' })[event.state] || '游戏状态未知'
  }
  if (event.type === 'area-entered') {
    return `进入 ${mapLabel(event.areaId)} · 区域等级 ${event.areaLevel}${event.mapTier && classifyArea(event.areaId).type === 'map' ? ` · 地图 T${event.mapTier}` : ''}`
  }
  if (event.type === 'character-level') return `角色升至 ${event.level} 级`
  return `客户端：${({ started: '监听中', waiting: '等待', resyncing: '重新同步', stopped: '停止', error: '错误' })[event.state] || event.state}`
}

function handleDpiScaleChange(value) {
  settingsStore.updateManualDpiScale(value)
}

async function handleDpiModeChange(mode) {
  settingsStore.updateDpiMode(mode)
  if (mode === 'auto') await handleRefreshDpi()
}

function getDpiSourceText() {
  return {
    game: '游戏窗口',
    history: '上次识别值',
    primary: '主屏倍率',
    manual: '手动设置'
  }[settingsStore.dpiSource] || '等待识别'
}

function getDpiStatusText() {
  if (settingsStore.dpiDetectionStatus === 'detecting') return '正在识别《流放之路》窗口所在显示器…'
  if (settingsStore.dpiDetectionStatus === 'success') {
    return settingsStore.dpiWindowTitle ? `已从“${settingsStore.dpiWindowTitle}”识别` : '已识别游戏窗口 DPI'
  }
  if (settingsStore.dpiDetectionStatus === 'error') {
    return `${settingsStore.dpiDetectionError}，当前使用${getDpiSourceText()}`
  }
  return `当前使用${getDpiSourceText()}，应用启动后会自动识别`
}

async function handleRefreshDpi() {
  const result = await settingsStore.refreshDpiScale({ force: true })
  if (result?.result?.serverMismatch) {
    serverMismatchStore.applyStatus(result.result.serverMismatch)
  }
  if (result.success) ElMessage.success(`已识别游戏 DPI：${Math.round(result.scaleFactor * 100)}%`)
  else ElMessage.warning(`${result.error}，继续使用${getDpiSourceText()} ${result.scaleFactor}`)
}

async function handleDebugModeChange(enabled) {
  const previous = settingsStore.debugMode
  settingsStore.updateDebugMode(enabled)
  try {
    const result = await electronApi.window.setDevToolsVisible(enabled)
    if (result && typeof result.visible === 'boolean') {
      settingsStore.updateDebugMode(result.visible)
    }
  } catch (error) {
    settingsStore.updateDebugMode(previous)
    ElMessage.error(error?.message || '切换调试模式失败')
  }
}

async function handleUpdateSourceChange(source) {
  const result = await settingsStore.updateApplicationUpdateSource(source)
  if (!result.success) ElMessage.error(result.error)
  else applicationUpdate.applyState({ ...(result.state || {}), source: settingsStore.updateSource })
}

async function handleUpdateChannelChange(channel) {
  const result = await settingsStore.updateApplicationUpdateChannel(channel)
  if (!result.success) ElMessage.error(result.error)
  else applicationUpdate.applyState({ ...(result.state || {}), channel: settingsStore.updateChannel })
}

async function handleUpdateAutoDownloadChange(enabled) {
  const result = await settingsStore.updateApplicationUpdateAutoDownload(enabled === true)
  if (!result.success) ElMessage.error(result.error)
  else applicationUpdate.applyState({ ...(result.state || {}), autoDownload: settingsStore.updateAutoDownload })
}

async function handleCheckUpdate() {
  const result = await applicationUpdate.check()
  if (result?.busy) ElMessage.info('更新操作正在进行')
}

async function handleDownloadUpdate() {
  const result = await applicationUpdate.download()
  if (result?.busy) ElMessage.info('更新操作正在进行')
}

async function handleInstallUpdate() {
  try {
    const result = await applicationUpdate.install()
    if (!result?.success) {
      const fallback = {
        'install-in-progress': '更新安装正在进行',
        'update-not-downloaded': '更新尚未下载完成',
        'update-record-failed': '更新内容保存失败，未开始安装',
        'cleanup-timeout': '安装前清理超时，应用将安全退出',
        'cleanup-failed': '安装前清理失败，应用将安全退出'
      }[result?.reason] || '更新安装失败'
      ElMessage.error(result?.reason ? fallback : (result?.state?.error || fallback))
    }
  } catch (error) {
    ElMessage.error(error?.message || '更新安装失败')
  }
}

function formatUpdateDate(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? String(value || '') : date.toLocaleString('zh-CN')
}

function formatUpdateBytes(value) {
  const bytes = Number(value) || 0
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

async function handleWindowCloseBehaviorChange(behavior) {
  const result = await settingsStore.updateWindowCloseBehavior(behavior)
  if (!result.success) ElMessage.error(result.error)
}
</script>

<style scoped lang="less">
.dpi-settings {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.dpi-input {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.update-settings {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.update-version-row,
.update-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.beta-pill {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--el-color-warning) 42%, transparent);
  background: color-mix(in srgb, var(--el-color-warning) 10%, transparent);
  color: var(--el-color-warning);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.02em;
}

.update-release-notes {
  width: 100%;
  max-height: 280px;
  box-sizing: border-box;
  margin: 0;
  padding: 12px 14px;
  overflow: auto;
  overflow-wrap: anywhere;
  border: 1px solid var(--border-base);
  border-radius: 6px;
  background: var(--bg-tertiary);
  color: var(--text-primary);
  font: inherit;
}

.client-log-switch-row,
.client-log-path-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  width: 100%;
}

.client-log-path {
  margin-top: 0;
  word-break: break-all;
}

.client-log-error {
  color: var(--danger-color);
}

.client-log-collapse {
  margin-top: 12px;
  border-top: 1px solid var(--border-lighter);
  border-bottom: none;

  :deep(.el-collapse-item__header) {
    background: transparent;
    color: var(--text-secondary);
    font-size: 13px;
    border-bottom: none;
    height: 38px;
  }

  :deep(.el-collapse-item__wrap) {
    background: transparent;
    border-bottom: none;
  }

  :deep(.el-collapse-item__content) {
    padding-bottom: 4px;
  }
}

.section-title--danger {
  color: var(--danger-color) !important;
}

.danger-zone-card {
  border-color: color-mix(in srgb, var(--danger-color) 36%, var(--border-base)) !important;
}

.danger-zone-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.danger-zone-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1 1 320px;
  min-width: 0;
}

.danger-zone-title {
  color: var(--text-primary);
  font-size: var(--font-size-base);
}
</style>
