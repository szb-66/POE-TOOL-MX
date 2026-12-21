<template>
  <section class="game-localization">
    <header class="localization-heading">
      <strong>国际服游戏汉化</strong>
      <span>支持 Steam 与官网独立客户端本体简繁汉化；市集翻译目前仅支持 Steam 版</span>
    </header>
    <el-alert v-if="!desktop" title="请在流放助手桌面版中使用游戏汉化" type="info" :closable="false" />
    <el-alert v-if="state.error || error" :title="state.error || error" type="error" :closable="false" />
    <el-alert v-if="state.mappingWarning" :title="state.mappingWarning" type="warning" :closable="false" />
    <el-alert v-if="state.resourceWarning" :title="state.resourceWarning" type="warning" :closable="false" />
    <el-alert v-if="desktop && !busy && !state.helperAvailable && !state.error && !error" title="未找到游戏资源读写组件，请重启助手；仍不可用时请重新安装完整桌面版。" type="warning" :closable="false" />
    <el-card shadow="never">
      <el-form label-position="top">
        <el-form-item label="国际服游戏安装目录">
          <div class="directory-row"><el-input v-model="gameDirectory" :disabled="busy" placeholder="留空自动检测，或选择 Steam / 官网独立客户端的 Path of Exile 文件夹" /><el-button :disabled="busy || !desktop" @click="pickDirectory">选择目录</el-button></div>
          <el-select v-if="state.games?.length > 1" v-model="gameDirectory" :disabled="busy" placeholder="选择已检测到的国际服客户端"><el-option v-for="game in state.games" :key="game.gameDirectory" :label="formatGameOption(game)" :value="game.gameDirectory" /></el-select>
        </el-form-item>
      </el-form>
      <p class="mode-guide"><strong>切换前请退出游戏。</strong>简体自动检测版本并更新资源，繁体使用游戏自带资源，无需联网。</p>
      <div class="actions">
        <el-button type="primary" :loading="busy && targetMode === 'simplified'" :disabled="busy || !desktop || !state.helperAvailable" @click="run('apply', input('simplified'))">切简体</el-button>
        <el-button :loading="busy && targetMode === 'traditional'" :disabled="busy || !desktop || !state.helperAvailable" @click="run('apply', input('traditional'))">切繁体</el-button>
        <el-button :loading="busy && !targetMode && (state.phase === 'restore' || pendingOperation === 'restore')" :disabled="busy || !desktop || !state.helperAvailable || !gameDirectory" @click="run('restore', input())">恢复原版</el-button>
      </div>
      <div class="market-translation-row">
        <span>市集翻译</span>
        <el-switch :model-value="marketState.autoEnabled" :disabled="busy || marketBusy || !desktop || marketState.closing || (isStandalone && !marketState.autoEnabled)" :loading="marketWaiting" aria-label="市集翻译" @change="value => runMarket(value ? 'enable' : 'disable')" />
        <span v-if="isStandalone" class="market-standalone-hint">官网独立客户端暂不支持市集翻译（仅支持 Steam 版）</span>
      </div>
      <p v-if="marketNotice" class="market-notice" role="status" aria-live="polite">{{ marketNotice }}</p>
      <p v-if="busy" role="status" aria-live="polite">{{ phaseLabel }}<span v-if="state.progress?.total">：{{ state.progress.completed }} / {{ state.progress.total }}</span></p>
      <el-alert v-else-if="applied && state.mappingState !== 'unavailable' && !state.error && !error" :title="appliedMode === 'traditional' ? '已切换繁体，可以启动游戏。' : '已切换简体，可以启动游戏。'" type="success" :closable="false" />
      <dl>
        <dt>游戏版本</dt><dd>{{ state.scan?.gameVersion || '点击切换按钮后自动检测' }}</dd>
        <template v-if="clientKindLabel"><dt>客户端类型</dt><dd>{{ clientKindLabel }}</dd></template>
        <dt>汉化状态</dt><dd>{{ localizationStatus }}</dd>
        <template v-if="state.preferredMode"><dt>语言选择</dt><dd>{{ state.preferredMode === 'traditional' ? '繁体' : '简体' }}（跨版本保留）</dd></template>
        <template v-if="state.sourceGameVersion && (appliedMode === 'simplified' || state.resourceWarning)"><dt>词库来源版本</dt><dd>{{ state.sourceGameVersion }}</dd></template>
        <template v-if="applied && appliedMode === 'simplified' && counts.simplified != null">
          <dt>简体 / 繁体 / 英文</dt><dd>{{ counts.simplified }} / {{ counts.traditional ?? 0 }} / {{ counts.english ?? 0 }}</dd>
        </template>
      </dl>
      <p>应用前自动备份并保留语言选择。游戏更新后，重新点击语言按钮即可复用兼容词库。简体未匹配内容保留繁体或英文。官网版若因异常中断或官方修复需还原，可运行游戏目录内的 PackCheck.exe 并重启一次官网启动器后重试。</p>
    </el-card>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { electronApi } from '../../api/electron.js'

const desktop = Boolean(window.electronAPI)
const state = ref({ supported: false, busy: false, helperAvailable: false })
const error = ref('')
const waiting = ref(false)
const pendingMode = ref(null)
const pendingOperation = ref('')
const gameDirectory = ref('')
const marketState = ref({ state: 'disabled', autoEnabled: false, enabled: false, busy: false, helperAvailable: false })
const marketWaiting = ref(false)
const marketError = ref('')
const marketBusy = computed(() => marketWaiting.value || marketState.value.busy)
const marketNotice = computed(() => marketError.value || (marketState.value.state === 'error' || (marketState.value.restartRequired && marketState.value.state !== 'active') ? marketState.value.reason || '重启游戏后生效' : ''))
const selectedClientKind = computed(() => {
  const current = String(gameDirectory.value || '').trim().toLowerCase()
  const matched = Array.isArray(state.value.games)
    ? state.value.games.find(item => String(item?.gameDirectory || '').trim().toLowerCase() === current)
    : null
  if (matched?.clientKind) return matched.clientKind
  if (current && current === String(state.value.gameDirectory || '').trim().toLowerCase()) {
    return state.value.clientKind || state.value.scan?.clientKind || null
  }
  return state.value.clientKind || state.value.scan?.clientKind || null
})
const isStandalone = computed(() => selectedClientKind.value === 'standalone')
const clientKindLabel = computed(() => selectedClientKind.value === 'standalone' ? '官网独立客户端（Content.ggpk）' : selectedClientKind.value === 'steam' ? 'Steam 国际服' : '')
function formatGameOption(game) {
  const tag = game?.clientKind === 'standalone' ? '[官网版]' : '[Steam]'
  return `${tag} ${game?.gameDirectory || ''}`
}
const busy = computed(() => waiting.value || state.value.busy || state.value.closing)
const targetMode = computed(() => state.value.targetMode || pendingMode.value)
const applied = computed(() => Boolean(state.value.mode || state.value.resourceVersion || state.value.scan?.applied))
const appliedMode = computed(() => state.value.mode || state.value.scan?.mode || 'simplified')
const counts = computed(() => state.value.scan?.counts || {})
const localizationStatus = computed(() => state.value.mappingState === 'unavailable' ? '需要重新切换语言' : applied.value ? appliedMode.value === 'traditional' ? '已切换繁体' : '已切换简体' : state.value.preferredMode ? '已保留语言选择，等待重新应用' : state.value.scan ? '尚未切换' : '等待检测')
const phaseLabel = computed(() => ({ scan: '正在检测游戏版本', check: '正在检查汉化资源更新', download: '正在下载汉化资源', apply: targetMode.value === 'traditional' ? '正在切换繁体' : '正在切换简体', restore: '正在恢复原版' })[state.value.phase] || (state.value.closing ? '正在退出或重启' : '正在准备'))
let unsubscribe = null
let unsubscribeMarket = null
let disposed = false
function receive(next) {
  if (disposed) return
  const directoryChanged = state.value.gameDirectory !== next.gameDirectory
  if (!next.error && !next.busy && (next.mode || next.scan?.applied)) error.value = ''
  state.value = next
  if (next.gameDirectory && (!gameDirectory.value || directoryChanged)) gameDirectory.value = next.gameDirectory
}
function input(mode) { return { gameDirectory: gameDirectory.value, ...(mode ? { mode } : {}) } }
async function run(operation, payload) {
  if (busy.value) return
  waiting.value = true; error.value = ''; pendingMode.value = payload?.mode || null; pendingOperation.value = operation
  try {
    const response = await electronApi.localization[operation](payload)
    if (!response?.success) throw new Error(response?.error?.message || '汉化操作失败')
    receive(response.data)
  } catch (reason) { if (!disposed) error.value = reason.message }
  finally { if (!disposed) { waiting.value = false; pendingMode.value = null; pendingOperation.value = '' } }
}
async function pickDirectory() {
  try {
    const response = await electronApi.localization.pickDirectory()
    if (!response?.success) throw new Error(response?.error?.message || '无法选择目录')
    if (!response.canceled) {
      gameDirectory.value = response.gameDirectory
      error.value = ''
    }
  } catch (reason) { error.value = reason.message }
}
function receiveMarket(next) {
  if (disposed) return
  if (!next.busy && (next.state === 'active' || next.autoEnabled !== marketState.value.autoEnabled)) marketError.value = ''
  marketState.value = next
}
async function runMarket(operation) {
  if (marketWaiting.value || (operation === 'enable' && (marketState.value.autoEnabled || busy.value))) return
  marketWaiting.value = true; marketError.value = ''
  try {
    const response = await electronApi.marketLocalization[operation]()
    if (!response?.success) throw new Error(response?.error?.message || '市集翻译操作失败')
    receiveMarket(response.data)
  } catch (reason) { if (!disposed) marketError.value = reason.message }
  finally { if (!disposed) marketWaiting.value = false }
}
onMounted(() => {
  unsubscribe = electronApi.localization.onState(receive); void run('status')
  if (electronApi.marketLocalization) {
    unsubscribeMarket = electronApi.marketLocalization.onState(receiveMarket)
    void runMarket('status')
  }
})
onBeforeUnmount(() => { disposed = true; unsubscribe?.(); unsubscribeMarket?.() })
</script>

<style scoped lang="less">
.game-localization { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.localization-heading { display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: baseline; }
.localization-heading span { color: var(--text-secondary); font-size: 12px; }
.game-localization :deep(.el-card__body) { padding: 16px; }
.game-localization :deep(.el-form-item) { margin-bottom: 12px; }
.directory-row + .el-select { margin-top: 8px; }
.mode-guide strong { color: var(--text-primary); }
p { margin: 0; color: var(--text-secondary); font-size: 13px; line-height: 1.6; }
.el-card .el-alert { margin-top: 10px; }
.directory-row { display: flex; width: 100%; gap: 12px; }
.actions { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 10px; }
.actions .el-button { margin-left: 0; }
.market-translation-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border-base); }
.market-standalone-hint { color: var(--text-secondary); font-size: 12px; }
.market-notice { color: var(--el-color-warning-dark-2); margin: 4px 0 0; font-size: 13px; }
dl { display: grid; grid-template-columns: auto 1fr auto 1fr; gap: 8px 16px; margin: 12px 0; padding: 12px; background: var(--el-fill-color-light); border-radius: 8px; font-size: 13px; }
dt { color: var(--text-secondary); }
dd { margin: 0; overflow-wrap: anywhere; }
</style>
