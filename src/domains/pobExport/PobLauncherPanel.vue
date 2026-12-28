<template>
  <section class="launcher-panel" aria-labelledby="pob-launcher-heading" :aria-busy="busy">
    <div class="launcher-top">
      <div class="launcher-heading"><h2 id="pob-launcher-heading">PoB 快速启动</h2></div>
      <div class="launcher-actions">
        <el-button v-if="activeOperation === 'install'" type="danger" :disabled="!canStop" @click="stop">{{ stopping ? '正在停止…' : '停止' }}</el-button>
        <template v-else>
          <el-tooltip :disabled="!installTooltip" :content="installTooltip" placement="top" :show-after="200">
            <span class="action-wrap">
              <el-button type="primary" :disabled="busy || !canInstall || !state.supported" @click="perform('install')">{{ installButtonLabel }}</el-button>
            </span>
          </el-tooltip>
          <el-tooltip v-if="showEnglishInstallOption" content="仅安装英文原版 PoB Portable（不含 PoeCharm）" placement="top" :show-after="200">
            <span class="action-wrap">
              <el-button plain :disabled="busy || !state.supported" @click="perform('install', { target: 'pob' })">仅装英文 PoB</el-button>
            </span>
          </el-tooltip>
        </template>
        <el-button v-if="activeOperation === 'update'" type="danger" :disabled="!canStop" @click="stop">{{ stopping ? '正在停止…' : '停止' }}</el-button>
        <el-tooltip v-else :disabled="!updateDisabledReason" :content="updateDisabledReason" placement="top" :show-after="200">
          <span class="action-wrap">
            <el-button :disabled="busy || !canUpdate || !state.supported" @click="perform('update')">更新</el-button>
          </span>
        </el-tooltip>
        <template v-if="canDualLaunch">
          <el-button type="success" :disabled="busy || !state.supported" @click="perform('start', 'charm')">启动中文版</el-button>
          <el-button type="success" plain :disabled="busy || !state.supported" @click="perform('start', 'pob')">启动英文原版</el-button>
        </template>
        <el-button v-else type="success" :disabled="busy || !canStartPob || !state.supported" @click="perform('start', 'pob')">启动</el-button>
      </div>
    </div>
    <div class="directory-row">
      <label for="pob-launcher-directory">PoB / PoeCharm 目录</label>
      <el-input id="pob-launcher-directory" v-model="directory" :disabled="busy || !state.supported" placeholder="请选择本地 PoB 或 PoeCharm 目录，或输入后按回车保存" @keyup.enter="saveDirectory" />
      <el-button v-if="directory.trim() !== state.directory" :disabled="busy || !state.supported" @click="saveDirectory">保存</el-button>
      <el-button :disabled="busy || !state.supported" @click="perform('pickDirectory')">选择目录</el-button>
      <el-tooltip v-if="!directory && state.detectedOfficialDirectory" :content="`检测到本机官方安装版：${state.detectedOfficialDirectory}`" placement="top" :show-after="200">
        <el-button :disabled="busy || !state.supported" @click="applyDetectedOfficial">探测官方版</el-button>
      </el-tooltip>
      <el-button :disabled="busy || !directory || !state.supported" @click="clearDirectory">清空</el-button>
    </div>
    <div class="component-status">
      <span class="component-item">
        PoeCharm：<el-tag :type="state.charm.installed ? 'success' : 'info'" size="small">{{ state.charm.installed ? '已安装' : '未安装' }}</el-tag>
        <small v-if="state.charm.installed" :title="state.charm.version">{{ versionLabel('charm') }}</small>
      </span>
      <span class="component-item">
        PoB：<el-tag :type="state.pob.installed ? 'success' : 'info'" size="small">{{ pobStatusTag }}</el-tag>
        <small v-if="state.pob.installed" :title="state.pob.version">{{ versionLabel('pob') }}</small>
      </span>
    </div>
    <p v-if="isOfficialInstalled" class="hint">已关联官方安装版 PoB（更新请使用 PoB 内置更新）；清空目录只解除关联。</p>
    <p v-else class="hint">支持 PoeCharm 中文版与英文原版 PoB（便携版 / 官方安装版），清空目录只解除关联。</p>
    <p v-if="!state.supported" class="hint">安装和启动功能需要在 Windows 桌面版中使用。</p>
    <div v-if="busy" class="progress" role="status">
      <p>{{ state.message }}<span v-if="progressDetail"> · {{ progressDetail }}</span></p>
      <el-progress :percentage="state.progress?.percent ?? 35" :indeterminate="state.progress?.percent == null" :show-text="state.progress?.percent != null" />
    </div>
    <p v-if="!busy && state.message && !error" class="status-message" role="status">{{ state.message }}</p>
    <el-alert v-if="state.warning" :title="state.warning" type="warning" show-icon :closable="false" />
    <el-alert v-if="error" class="launcher-alert" :title="error" type="error" show-icon :closable="false" />
    <p v-if="isGithubNetworkError" class="hint error-recovery-hint">
      如果当前网络不便直连 GitHub，也可以先手动下载解压 PoB / PoeCharm 后点击上方「选择目录」直接关联；若仅需使用构筑诊断，可前往「构筑诊断与优化」切换免安装的「在线 PoB」模式。
    </p>
    <el-button v-if="error" class="retry" :disabled="busy" size="small" @click="perform('getState')">重新检测</el-button>
  </section>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { electronApi } from '@/api/electron'

const api = electronApi.pobLauncher
const state = ref({
  directory: '',
  detectedOfficialDirectory: '',
  layoutKind: 'empty',
  charm: { installed: false, version: '' },
  pob: { installed: false, version: '', headlessReady: false, installKind: 'none', updatable: false, relativePrefix: null },
  busy: false,
  supported: true
})
const directory = ref('')
const pending = ref(false)
const requestedOperation = ref('')
const stopPending = ref(false)
const error = ref('')
const busy = computed(() => pending.value || state.value.busy)
const isGithubNetworkError = computed(() => Boolean(error.value && /GitHub|海外下载源/i.test(error.value)))
const isOfficialInstalled = computed(() => state.value.pob?.installKind === 'installed')
const canDualLaunch = computed(() => Boolean(state.value.charm?.installed && state.value.pob?.installed))
const canStartPob = computed(() => Boolean(state.value.pob?.installed))
const isPatchPobMode = computed(() => Boolean(state.value.charm?.installed && !state.value.pob?.installed))
const isPatchCharmMode = computed(() => Boolean(
  !state.value.charm?.installed &&
  state.value.pob?.installed &&
  !isOfficialInstalled.value &&
  state.value.pob?.relativePrefix &&
  state.value.pob.relativePrefix !== ''
))
const showEnglishInstallOption = computed(() => Boolean(!state.value.charm?.installed && !state.value.pob?.installed))
const canInstall = computed(() => {
  if (isOfficialInstalled.value) return false
  if (!state.value.charm?.installed && !state.value.pob?.installed) return true
  if (isPatchPobMode.value || isPatchCharmMode.value) return true
  return false
})
const installButtonLabel = computed(() => {
  if (isPatchPobMode.value) return '补装 PoB'
  if (isPatchCharmMode.value) return '补装 PoeCharm'
  return '安装'
})
const installTooltip = computed(() => {
  if (isOfficialInstalled.value) return '当前目录已关联官方安装版 PoB'
  if (isPatchPobMode.value) return '仅下载补齐 PoB Portable，不覆盖已有 PoeCharm'
  if (isPatchCharmMode.value) return '仅下载补齐 PoeCharm，不覆盖已有 PoB'
  if (!state.value.charm?.installed && !state.value.pob?.installed) return '下载并安装中文版（PoeCharm + PoB Portable）'
  return ''
})
const canUpdate = computed(() => Boolean(
  state.value.pob?.installed &&
  !isOfficialInstalled.value &&
  state.value.pob?.updatable !== false
))
const updateDisabledReason = computed(() => {
  if (isOfficialInstalled.value) return '官方安装版请使用 PoB 内置更新'
  if (isPatchPobMode.value) return '请先点击「补装 PoB」补齐组件'
  return ''
})
const pobStatusTag = computed(() => {
  if (!state.value.pob?.installed) return '未安装'
  return isOfficialInstalled.value ? '已安装 · 官方安装版' : '已安装 · 便携版'
})
const activeOperation = computed(() => state.value.busy && state.value.operation ? state.value.operation : requestedOperation.value)
const stopping = computed(() => stopPending.value || state.value.stopping)
const canStop = computed(() => state.value.busy && state.value.cancellable && !stopping.value)
const formatBytes = value => value < 1024 ? `${value} B` : value < 1024 ** 2 ? `${(value / 1024).toFixed(1)} KB` : `${(value / 1024 ** 2).toFixed(1)} MB`
const progressDetail = computed(() => {
  const progress = state.value.progress
  if (!progress || progress.received == null) return ''
  const format = value => progress.unit === 'files' ? `${value} 个文件` : formatBytes(value)
  const base = progress.total ? `${format(progress.received)} / ${format(progress.total)}` : format(progress.received)
  const speed = progress.unit === 'bytes' && progress.speed > 0 ? ` · ${formatBytes(progress.speed)}/s` : ''
  return `${base}${speed}`
})
let unsubscribe
function apply(snapshot) {
  if (!snapshot || (snapshot.revision != null && snapshot.revision < (state.value.revision ?? -1))) return false
  const nextPob = snapshot.pob || {}
  const nextInstallKind = nextPob.installKind || (nextPob.installed ? 'portable' : 'none')
  state.value = {
    detectedOfficialDirectory: '',
    layoutKind: 'empty',
    ...snapshot,
    charm: { installed: false, version: '', ...(snapshot.charm || {}) },
    pob: {
      installed: false,
      version: '',
      headlessReady: false,
      relativePrefix: null,
      ...nextPob,
      installKind: nextInstallKind,
      updatable: nextPob.updatable !== undefined ? Boolean(nextPob.updatable) : (Boolean(nextPob.installed) && nextInstallKind !== 'installed')
    }
  }
  error.value = snapshot.error || ''
  if (!snapshot.busy) directory.value = snapshot.directory
  return true
}
function versionLabel(key) {
  const version = state.value[key]?.version
  return version ? (key === 'charm' ? `提交 ${version.slice(0, 7)}` : version) : '版本未知'
}
async function perform(method, value) {
  if (busy.value) return
  pending.value = true
  requestedOperation.value = ['install', 'update'].includes(method) ? method : ''
  error.value = ''
  let previousOperationId = state.value.operationId
  try {
    // Commit an edited path before using an action, including click-before-blur cases.
    if (['install', 'update', 'start'].includes(method) && directory.value.trim() !== state.value.directory) {
      const saved = await api.setDirectory(directory.value)
      if (saved.state) apply(saved.state)
      if (!saved.success) { error.value = saved.error; return }
    }
    previousOperationId = state.value.operationId
    const result = value === undefined ? await api[method]() : await api[method](value)
    if (result.state && !apply(result.state)) return
    if (!result.success && !result.cancelled) error.value = result.error || '操作失败，请重试'
  } catch (failure) { await reconcile(failure, method, previousOperationId) }
  finally { pending.value = false; requestedOperation.value = '' }
}
async function reconcile(failure, method, previousOperationId) {
  try {
    const result = await api.getState()
    if (!result?.state) throw failure
    if (!apply(result.state)) return
    if (!result.success && !result.cancelled) error.value = result.error || '状态检测失败，请重试'
    else if (['install', 'update'].includes(method) &&
      (result.state.operation !== method || result.state.operationId === previousOperationId)) {
      error.value = '连接已恢复，但未能确认本次操作，请重新检测后重试'
    }
  } catch {
    error.value = `PoB 启动助手通信失败，请重启助手后重试（${failure?.name || 'IPCError'}）`
  }
}
async function stop() {
  if (!canStop.value) return
  stopPending.value = true
  try {
    const result = await api.stop(state.value.operationId)
    if (result.state && !apply(result.state)) return
    if (!result.success) error.value = result.error
  } catch (failure) { await reconcile(failure) }
  finally { stopPending.value = false }
}
function saveDirectory() { return perform('setDirectory', directory.value) }
function clearDirectory() { directory.value = ''; return saveDirectory() }
function applyDetectedOfficial() {
  if (!state.value.detectedOfficialDirectory) return
  directory.value = state.value.detectedOfficialDirectory
  return saveDirectory()
}
onMounted(() => { unsubscribe = api.onState(apply); perform('getState') })
onUnmounted(() => unsubscribe?.())
</script>

<style scoped lang="less">
.launcher-panel { padding: 14px 16px; border: 1px solid var(--border-base); border-radius: 10px; background: var(--bg-primary); }
.launcher-top, .directory-row, .launcher-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.launcher-top { justify-content: space-between; margin-bottom: 12px; }
.launcher-heading h2 { margin: 0; font-size: 16px; color: var(--text-primary); }
.launcher-panel .el-button { margin-left: 0; }
.action-wrap { display: inline-flex; align-items: center; }
.directory-row { font-size: 13px; label { white-space: nowrap; flex-shrink: 0; color: var(--text-primary); } .el-input { flex: 1; min-width: 160px; } }
.component-status { display: flex; flex-wrap: wrap; gap: 10px 24px; margin-top: 10px; font-size: 13px; }
.component-item { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 4px; small { margin-left: 4px; color: var(--text-secondary); } }
.hint { margin: 6px 0 0; color: var(--text-secondary); font-size: 12px; line-height: 1.7; }
.status-message { font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; }
.progress, .el-alert { margin-top: 16px; }
.launcher-alert :deep(.el-alert__title) { line-height: 1.6; overflow-wrap: anywhere; }
.retry { margin-top: 10px; }
@media (max-width: 680px) { .directory-row { flex-wrap: wrap; .el-input { flex-basis: 100%; } } }
</style>
