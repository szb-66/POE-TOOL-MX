<template>
  <section class="game-localization">
    <header class="localization-heading">
      <strong>国际服游戏汉化</strong>
      <span>支持 Steam、Epic 与官网独立客户端本体简繁汉化；市集翻译目前仅支持 Steam 版</span>
    </header>
    <el-alert v-if="!desktop" title="请在流放助手桌面版中使用游戏汉化" type="info" :closable="false" />
    <el-alert v-if="activeState.error || error" :title="activeState.error || error" type="error" :closable="false" />
    <el-alert v-if="activeState.mappingWarning" :title="activeState.mappingWarning" type="warning" :closable="false" />
    <el-alert v-if="activeState.resourceWarning" :title="activeState.resourceWarning" type="warning" :closable="false" />
    <el-alert v-if="desktop && !busy && !state.helperAvailable && !activeState.error && !error" title="未找到游戏资源读写组件，请重启助手；仍不可用时请重新安装完整桌面版。" type="warning" :closable="false" />
    <el-card shadow="never">
      <el-form label-position="top">
        <el-form-item label="国际服游戏安装目录">
          <div class="client-directory-control">
            <el-segmented
              v-model="selectedClientKind"
              :options="clientKindOptions"
              :disabled="busy || switchingClient"
              class="client-kind-segmented"
              aria-label="国际服客户端版本"
              @change="handleClientKindChange"
            />
            <div class="directory-row">
              <el-input
                :model-value="gameDirectory"
                :disabled="busy || switchingClient"
                :placeholder="directoryPlaceholder"
                @update:model-value="onDirectoryInput"
                @blur="commitDirectory"
                @keyup.enter="commitDirectory"
              />
              <el-button :disabled="busy || switchingClient || !desktop" @click="pickDirectory">选择目录</el-button>
            </div>
          </div>
        </el-form-item>
      </el-form>
      <p class="mode-guide"><strong>切换前请退出游戏。</strong>简体自动检测版本并更新资源，繁体使用游戏自带资源，无需联网。</p>
      <div class="actions">
        <el-button type="primary" :loading="busy && targetMode === 'simplified'" :disabled="busy || switchingClient || !desktop || !state.helperAvailable" @click="run('apply', input('simplified'))">切简体</el-button>
        <el-button :loading="busy && targetMode === 'traditional'" :disabled="busy || switchingClient || !desktop || !state.helperAvailable" @click="run('apply', input('traditional'))">切繁体</el-button>
        <el-button :loading="busy && !targetMode && (state.phase === 'restore' || pendingOperation === 'restore')" :disabled="busy || switchingClient || !desktop || !state.helperAvailable || !gameDirectory.trim()" @click="run('restore', input())">恢复原版</el-button>
        <el-button plain :loading="busy && !targetMode && (state.phase === 'reset' || pendingOperation === 'resetToEnglish')" :disabled="busy || switchingClient || !desktop || !state.helperAvailable" @click="openResetConfirm">重置为英文原版</el-button>
      </div>
      <div v-if="showLanguageResidualBanner" class="config-language-banner" role="status" aria-live="polite">
        <div class="banner-copy">
          <strong>{{ languageResidualBannerTitle }}</strong>
          <span>未启用助手汉化时，游戏仍处于非英文配置会导致国际服无法解析中文物品。请关闭游戏后一键切回英文。</span>
        </div>
        <el-button size="small" type="warning" plain :disabled="busy || switchingClient || !desktop || !state.helperAvailable" @click="openResetConfirm">一键重置为英文原版</el-button>
      </div>
      <div v-if="showThirdPartyResidualGuide" class="third-party-residual-card" role="status" aria-live="polite">
        <div class="residual-header">
          <strong>{{ thirdPartyResidualTitle }}</strong>
          <p class="residual-desc">流放助手不会强改或覆写第三方补丁改动过的游戏本体文件，请先通过官方方式修复后再重新检测：</p>
        </div>
        <ul class="residual-signal-list">
          <li v-for="signal in thirdPartySignalLabels" :key="signal.code">{{ signal.label }}</li>
        </ul>
        <div class="residual-actions">
          <el-button v-if="isStandalone" type="primary" size="small" :disabled="busy || switchingClient || !desktop || !gameDirectory.trim()" @click="openGameDirectory">打开游戏目录（运行 PackCheck.exe）</el-button>
          <el-button v-else-if="isEpic" type="primary" size="small" :disabled="busy || switchingClient || !desktop || !gameDirectory.trim()" @click="openGameDirectory">打开游戏目录（通过 Epic Games Launcher 验证）</el-button>
          <el-button v-else type="primary" size="small" :disabled="busy || switchingClient || !desktop" @click="openSteamValidate">Steam 验证游戏完整性</el-button>
          <el-button size="small" :loading="busy && pendingOperation === 'scan'" :disabled="busy || switchingClient || !desktop || !state.helperAvailable" @click="recheckDiagnostic">重新检测</el-button>
        </div>
        <p v-if="guideActionNotice" class="guide-action-notice">{{ guideActionNotice }}</p>
      </div>
      <div class="market-translation-row">
        <span>市集翻译</span>
        <el-switch :model-value="marketState.autoEnabled" :disabled="busy || switchingClient || marketBusy || !desktop || marketState.closing || ((isStandalone || isEpic) && !marketState.autoEnabled)" :loading="marketWaiting" aria-label="市集翻译" @change="value => runMarket(value ? 'enable' : 'disable')" />
        <span v-if="isStandalone" class="market-standalone-hint">官网独立客户端暂不支持市集翻译（仅支持 Steam 版）</span>
        <span v-else-if="isEpic" class="market-standalone-hint">Epic 客户端暂不支持市集翻译（仅支持 Steam 版）</span>
      </div>
      <p v-if="marketNotice" class="market-notice" role="status" aria-live="polite">{{ marketNotice }}</p>
      <p v-if="busy" role="status" aria-live="polite">{{ phaseLabel }}<span v-if="state.progress?.total">：{{ state.progress.completed }} / {{ state.progress.total }}</span></p>
      <el-alert v-else-if="showResetSuccessAlert" :title="resetSuccessAlertTitle" type="success" :closable="false" />
      <el-alert v-else-if="applied && activeState.mappingState !== 'unavailable' && !activeState.error && !error" :title="appliedAlertTitle" type="success" :closable="false" />
      <dl>
        <dt>游戏版本</dt><dd>{{ activeState.scan?.gameVersion || '点击切换按钮后自动检测' }}</dd>
        <template v-if="clientKindLabel"><dt>客户端类型</dt><dd>{{ clientKindLabel }}</dd></template>
        <dt>汉化状态</dt><dd>{{ localizationStatus }}</dd>
        <template v-if="configLanguageDisplay">
          <dt>游戏配置语言</dt>
          <dd :class="{ 'config-lang-warn': isConfigLanguageWarning }">{{ configLanguageDisplay }}</dd>
        </template>
        <template v-if="thirdPartySignalLabels.length > 0">
          <dt>第三方补丁检测</dt>
          <dd class="config-lang-warn">检测到残留（{{ thirdPartySignalLabels.length }} 项）</dd>
        </template>
        <template v-if="activeState.preferredMode"><dt>语言选择</dt><dd>{{ activeState.preferredMode === 'traditional' ? '繁体' : '简体' }}（跨版本保留）</dd></template>
        <template v-if="activeState.sourceGameVersion && ((applied && appliedMode === 'simplified') || activeState.resourceWarning)"><dt>词库来源版本</dt><dd>{{ activeState.sourceGameVersion }}</dd></template>
        <template v-if="applied && appliedMode === 'simplified' && counts.simplified != null">
          <dt>简体 / 繁体 / 英文</dt><dd>{{ counts.simplified }} / {{ counts.traditional ?? 0 }} / {{ counts.english ?? 0 }}</dd>
        </template>
      </dl>
      <p>应用前自动备份并保留语言选择。游戏更新后，重新点击语言按钮即可复用兼容词库。简体未匹配内容保留繁体或英文。官网版若因异常中断或官方修复需还原，可运行游戏目录内的 PackCheck.exe 并重启一次官网启动器后重试；Steam / Epic 版请在对应启动器中验证游戏文件完整性后重试。</p>
    </el-card>
    <el-dialog
      v-if="resetConfirmVisible"
      :model-value="true"
      title="确认重置为英文原版"
      width="480px"
      :close-on-click-modal="!busy"
      @update:model-value="val => { if (!val) resetConfirmVisible = false }"
    >
      <div class="reset-confirm-body">
        <p class="reset-confirm-lead">执行重置将按以下安全边界处理，请确认后再继续：</p>
        <ol class="reset-confirm-list">
          <li><strong>请先完全关闭游戏</strong>（官网版还需退出更新器 / PackCheck），否则游戏退出时会把旧语言写回配置文件。</li>
          <li>若存在助手自身汉化，将先安全还原受管补丁；随后把 <code>production_Config.ini</code> 语言切回英文（<code>en</code>）并归档清理本地异常状态缓存。</li>
          <li><strong>绝不修改或覆写第三方补丁（如 A 大补丁）改动过的游戏本体文件</strong>；重置后若仍检出残留，将引导您使用官方修复工具。</li>
        </ol>
        <el-alert
          v-if="activeState.otherClientActive"
          :title="dualClientResetWarning"
          type="warning"
          :closable="false"
        />
      </div>
      <template #footer>
        <div class="reset-dialog-footer">
          <el-button :disabled="busy" @click="resetConfirmVisible = false">取消</el-button>
          <el-button type="primary" :loading="busy && pendingOperation === 'resetToEnglish'" :disabled="busy" @click="confirmResetToEnglish">确认重置为英文原版</el-button>
        </div>
      </template>
    </el-dialog>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { electronApi } from '../../api/electron.js'

const CLIENT_KINDS = ['standalone', 'steam', 'epic']
const clientKindOptions = [
  { label: '官网版', value: 'standalone' },
  { label: 'Steam 版', value: 'steam' },
  { label: 'Epic 版', value: 'epic' }
]
const THIRD_PARTY_SIGNAL_LABELS = {
  libggpk3_reference: '游戏资源索引仍包含 LibGGPK3/ 第三方补丁引用',
  dat_probe_mismatch: '游戏英文文本校验未通过（ClientStrings 可能已被第三方汉化改写）',
  languages_dat_modified: '游戏语言入口表（data/languages.dat）被第三方修改',
  ggpk_format_invalid: '官网版 Content.ggpk 资源容器校验异常',
  bundle_format_invalid: '游戏资源索引或资源包格式校验异常',
  dat_schema_mismatch: '游戏文本表结构异常或版本不匹配',
  data_invalid: '游戏资源读取校验异常'
}
const desktop = Boolean(window.electronAPI)
const state = ref({ supported: false, busy: false, helperAvailable: false })
const error = ref('')
const waiting = ref(false)
const switchingClient = ref(false)
const pendingMode = ref(null)
const pendingOperation = ref('')
const selectedClientKind = ref('steam')
const rememberedDirectories = ref({ standalone: '', steam: '', epic: '' })
const gameDirectory = ref('')
const directoryDirty = ref(false)
const marketState = ref({ state: 'disabled', autoEnabled: false, enabled: false, busy: false, helperAvailable: false })
const marketWaiting = ref(false)
const marketError = ref('')
const resetConfirmVisible = ref(false)
const guideActionNotice = ref('')
let hasUserSelectedKind = false
let lastSelectedKind = 'steam'
let selectionRequestId = 0
let preserveSwitchError = false
let pendingCommit = null

function normalizedClientKind(value) {
  return CLIENT_KINDS.includes(value) ? value : null
}

function inferKindFromState(snapshot) {
  const explicit = normalizedClientKind(snapshot?.clientKind)
  if (explicit) return explicit
  const current = String(snapshot?.gameDirectory || '').trim().toLowerCase()
  const matched = Array.isArray(snapshot?.games)
    ? snapshot.games.find(item => String(item?.gameDirectory || '').trim().toLowerCase() === current)
    : null
  const matchedKind = normalizedClientKind(matched?.clientKind)
  if (matchedKind) return matchedKind
  const scanKind = normalizedClientKind(snapshot?.scan?.clientKind)
  if (scanKind) return scanKind
  const configured = CLIENT_KINDS.filter(kind => snapshot?.gameDirectories?.[kind])
  if (configured.length === 1) return configured[0]
  return null
}

function detectedDirectoryForKind(snapshot, kind) {
  if (!Array.isArray(snapshot?.games)) return ''
  const matching = snapshot.games.filter(item => item?.clientKind === kind && item?.gameDirectory)
  return matching.length === 1 ? String(matching[0].gameDirectory) : ''
}

const marketBusy = computed(() => marketWaiting.value || marketState.value.busy)
const marketNotice = computed(() => marketError.value || (marketState.value.state === 'error' || (marketState.value.restartRequired && marketState.value.state !== 'active') ? marketState.value.reason || '重启游戏后生效' : ''))
const stateMatchesSelection = computed(() => {
  const stateKind = inferKindFromState(state.value)
  if (!stateKind) return true
  return stateKind === selectedClientKind.value
})
const activeState = computed(() => (stateMatchesSelection.value
  ? state.value
  : {
      ...state.value,
      mode: null,
      preferredMode: null,
      resourceVersion: '',
      sourceGameVersion: '',
      scan: null,
      lastResetResult: null,
      thirdPartyPatchSignals: [],
      mappingState: 'none',
      mappingWarning: '',
      resourceWarning: '',
      error: ''
    }))
const isStandalone = computed(() => selectedClientKind.value === 'standalone')
const isEpic = computed(() => selectedClientKind.value === 'epic')
const clientKindLabel = computed(() => selectedClientKind.value === 'standalone'
  ? '官网独立客户端（Content.ggpk）'
  : selectedClientKind.value === 'epic'
    ? 'Epic 国际服（Bundles2）'
    : 'Steam 国际服')
const directoryPlaceholder = computed(() => selectedClientKind.value === 'standalone'
  ? '留空自动检测，或选择官网独立客户端安装目录（含 Content.ggpk）'
  : selectedClientKind.value === 'epic'
    ? '留空自动检测，或选择 Epic Games 中的 Path of Exile 文件夹'
    : '留空自动检测，或选择 Steam 库中的 Path of Exile 文件夹')
const busy = computed(() => waiting.value || state.value.busy || state.value.closing)
const targetMode = computed(() => state.value.targetMode || pendingMode.value)
const applied = computed(() => Boolean((activeState.value.mode || activeState.value.resourceVersion || activeState.value.scan?.applied) && activeState.value.mappingState !== 'unavailable' && !activeState.value.scan?.externalRevertDetected))
const appliedMode = computed(() => activeState.value.mode || activeState.value.scan?.mode || 'simplified')
const appliedAlertTitle = computed(() => (appliedMode.value === 'traditional' ? '已切换繁体，可以启动游戏。' : '已切换简体，可以启动游戏。'))
const counts = computed(() => activeState.value.scan?.counts || {})
const configLanguage = computed(() => {
  const raw = activeState.value.configLanguage ?? activeState.value.scan?.configLanguage ?? null
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null
})
const isConfigLanguageWarning = computed(() => {
  if (!configLanguage.value || configLanguage.value === 'en' || configLanguage.value === 'missing') return false
  if (configLanguage.value === 'fr' && applied.value) return false
  return true
})
const configLanguageDisplay = computed(() => {
  const lang = configLanguage.value
  if (!lang) return ''
  if (lang === 'en') return '英文 (en)'
  if (lang === 'missing') return '未配置（默认英文）'
  if (lang === 'duplicate') return '存在重复语言项 (duplicate)'
  if (lang === 'zh-TW') return applied.value ? '繁体中文 (zh-TW)' : '繁体中文 (zh-TW) · 未切回英文'
  if (lang === 'zh-CN') return applied.value ? '简体中文 (zh-CN)' : '简体中文 (zh-CN) · 未切回英文'
  if (lang === 'fr') return applied.value ? '汉化槽位 (fr)' : '法语槽位残留 (fr)'
  return applied.value ? lang : `${lang} · 未切回英文`
})
const thirdPartyPatchSignals = computed(() => {
  const fromReset = Array.isArray(activeState.value.lastResetResult?.remainingThirdPartySignals)
    ? activeState.value.lastResetResult.remainingThirdPartySignals
    : []
  const fromStatus = Array.isArray(activeState.value.thirdPartyPatchSignals)
    ? activeState.value.thirdPartyPatchSignals
    : []
  const fromScan = Array.isArray(activeState.value.scan?.thirdPartyPatchSignals)
    ? activeState.value.scan.thirdPartyPatchSignals
    : []
  const merged = fromStatus.length ? fromStatus : (fromScan.length ? fromScan : fromReset)
  return [...new Set(merged.filter(item => typeof item === 'string' && item.trim()))]
})
const thirdPartySignalLabels = computed(() => thirdPartyPatchSignals.value.map(code => ({
  code,
  label: THIRD_PARTY_SIGNAL_LABELS[code] || `检测到异常补丁信号（${code}）`
})))
const showThirdPartyResidualGuide = computed(() => !busy.value && thirdPartyPatchSignals.value.length > 0)
const thirdPartyResidualTitle = computed(() => activeState.value.lastResetResult?.reset
  ? '游戏语言与助手状态已重置为英文，但仍检测到第三方补丁文件残留'
  : '检测到游戏资源包含第三方补丁残留')
const showLanguageResidualBanner = computed(() => !busy.value && !applied.value && isConfigLanguageWarning.value && !showThirdPartyResidualGuide.value)
const languageResidualBannerTitle = computed(() => {
  const lang = configLanguage.value
  if (lang === 'fr') return '检测到游戏配置语言仍停留在法语汉化槽位 (fr)'
  if (lang === 'duplicate') return '检测到 production_Config.ini 存在重复语言项'
  return `检测到游戏配置语言为 ${configLanguageDisplay.value}`
})
const showResetSuccessAlert = computed(() => Boolean(
  activeState.value.lastResetResult?.reset
  && !applied.value
  && thirdPartyPatchSignals.value.length === 0
  && !activeState.value.error
  && !error.value
))
const resetSuccessAlertTitle = computed(() => {
  const result = activeState.value.lastResetResult
  const suffix = result?.sharedConfigAffected ? '（另一客户端的共享配置语言已同步切回英文）' : ''
  return `已重置为英文原版（游戏配置语言已设为 en，未检测到第三方补丁残留）${suffix}，现在可直接启动游戏或点击「切简体」。`
})
const otherActiveClientLabel = computed(() => activeState.value.otherActiveClientKind === 'standalone'
  ? '官网独立客户端'
  : activeState.value.otherActiveClientKind === 'steam'
    ? 'Steam 国际服'
    : activeState.value.otherActiveClientKind === 'epic'
      ? 'Epic 国际服'
      : '另一国际服客户端')
const dualClientResetWarning = computed(() => `检测到${otherActiveClientLabel.value}当前正启用助手汉化；两客户端共享同一份 production_Config.ini，继续重置会同步将其语言切回英文。`)
const localizationStatus = computed(() => activeState.value.scan?.externalRevertDetected ? '已被官方修复还原（未生效）' : activeState.value.mappingState === 'unavailable' ? '需要重新切换语言' : applied.value ? appliedMode.value === 'traditional' ? '已切换繁体' : '已切换简体' : activeState.value.preferredMode ? '已保留语言选择，等待重新应用' : activeState.value.scan ? '尚未切换' : '等待检测')
const phaseLabel = computed(() => ({ scan: '正在检测游戏版本', check: '正在检查汉化资源更新', download: '正在下载汉化资源', apply: targetMode.value === 'traditional' ? '正在切换繁体' : '正在切换简体', restore: '正在恢复原版', reset: '正在重置为英文原版' })[state.value.phase] || (state.value.closing ? '正在退出或重启' : '正在准备'))
let unsubscribe = null
let unsubscribeMarket = null
let disposed = false

function updateRememberedDirectories(next, nextKind) {
  const nextDirectories = { ...rememberedDirectories.value }
  if (next.gameDirectories && typeof next.gameDirectories === 'object') {
    for (const kind of CLIENT_KINDS) {
      nextDirectories[kind] = String(next.gameDirectories[kind] || '')
    }
  } else {
    if (nextKind && next.gameDirectory) {
      nextDirectories[nextKind] = String(next.gameDirectory)
    } else if (!nextKind && next.gameDirectory) {
      nextDirectories[selectedClientKind.value] = String(next.gameDirectory)
    }
    for (const kind of CLIENT_KINDS) {
      if (!nextDirectories[kind]) {
        const detected = detectedDirectoryForKind(next, kind)
        if (detected) nextDirectories[kind] = detected
      }
    }
  }
  rememberedDirectories.value = nextDirectories
  return nextDirectories
}

function receive(next, { preserveError = false } = {}) {
  if (disposed || !next || typeof next !== 'object') return
  const nextKind = inferKindFromState(next)
  if (switchingClient.value && nextKind && nextKind !== selectedClientKind.value) {
    updateRememberedDirectories(next, nextKind)
    return
  }
  const prevState = state.value
  const prevKind = inferKindFromState(prevState)
  const directoryChanged = prevState.gameDirectory !== next.gameDirectory
  const kindChanged = prevKind !== nextKind
  if (!preserveError && !preserveSwitchError && !next.error && !next.busy && (next.mode || next.scan?.applied || next.lastResetResult?.reset)) {
    error.value = ''
  }
  state.value = next

  const nextDirectories = updateRememberedDirectories(next, nextKind)

  if (nextKind && (kindChanged || !hasUserSelectedKind)) {
    selectedClientKind.value = nextKind
    lastSelectedKind = nextKind
  }
  const activeKind = selectedClientKind.value
  if (next.gameDirectories && typeof next.gameDirectories === 'object') {
    const serverDir = String(next.gameDirectories[activeKind] || '')
    if (kindChanged || directoryChanged || !directoryDirty.value) {
      gameDirectory.value = serverDir
      directoryDirty.value = false
    }
  } else if (next.gameDirectory && (!gameDirectory.value || directoryChanged || kindChanged)) {
    gameDirectory.value = String(next.gameDirectory)
    directoryDirty.value = false
  } else if (kindChanged) {
    gameDirectory.value = String(nextDirectories[activeKind] || '')
    directoryDirty.value = false
  }
}

function input(mode) {
  return {
    clientKind: selectedClientKind.value,
    gameDirectory: String(gameDirectory.value || '').trim(),
    ...(mode ? { mode } : {})
  }
}

function onDirectoryInput(value) {
  const nextValue = String(value ?? '')
  gameDirectory.value = nextValue
  directoryDirty.value = true
  rememberedDirectories.value = {
    ...rememberedDirectories.value,
    [selectedClientKind.value]: nextValue
  }
}

async function commitDirectory() {
  if (busy.value || switchingClient.value || !directoryDirty.value) return
  const kind = selectedClientKind.value
  const trimmed = String(gameDirectory.value || '').trim()
  const serverDir = String(state.value.gameDirectories?.[kind] ?? (inferKindFromState(state.value) === kind ? state.value.gameDirectory : '') ?? '').trim()
  directoryDirty.value = false
  rememberedDirectories.value = { ...rememberedDirectories.value, [kind]: trimmed }
  if (!desktop || typeof electronApi.localization.selectClient !== 'function' || trimmed === serverDir) return
  const requestId = ++selectionRequestId
  const commitPromise = (async () => {
    try {
      const response = await electronApi.localization.selectClient({ clientKind: kind, gameDirectory: trimmed })
      if (!response?.success) {
        const message = response?.error?.message || '无法保存目录设置'
        if (!disposed && requestId === selectionRequestId && !busy.value) error.value = message
        return { ok: false, message }
      }
      if (!disposed && requestId === selectionRequestId && !busy.value) {
        error.value = ''
        receive(response.data)
      }
      return { ok: true, message: '' }
    } catch (reason) {
      const message = reason?.message || '无法保存目录设置'
      if (!disposed && requestId === selectionRequestId) error.value = message
      return { ok: false, message }
    }
  })()
  const tracked = { kind, promise: commitPromise }
  pendingCommit = tracked
  try {
    await commitPromise
  } finally {
    if (pendingCommit === tracked) pendingCommit = null
  }
}

async function handleClientKindChange(nextKind) {
  if (!CLIENT_KINDS.includes(nextKind) || busy.value) return
  const prevKind = lastSelectedKind
  const prevDirty = directoryDirty.value
  const prevDraft = String(gameDirectory.value || '').trim()
  const activePrevCommit = !prevDirty && prevKind && prevKind !== nextKind && pendingCommit?.kind === prevKind
    ? pendingCommit
    : null
  hasUserSelectedKind = true
  lastSelectedKind = nextKind
  selectedClientKind.value = nextKind
  if (prevDirty && prevKind && prevKind !== nextKind) {
    rememberedDirectories.value = { ...rememberedDirectories.value, [prevKind]: prevDraft }
  }
  gameDirectory.value = String(rememberedDirectories.value[nextKind] || '')
  directoryDirty.value = false
  error.value = ''
  guideActionNotice.value = ''
  preserveSwitchError = false
  if (!desktop || typeof electronApi.localization.selectClient !== 'function') return
  const requestId = ++selectionRequestId
  switchingClient.value = true
  let prevSaveError = ''
  try {
    if (prevDirty && prevKind && prevKind !== nextKind) {
      try {
        const savedPrev = await electronApi.localization.selectClient({ clientKind: prevKind, gameDirectory: prevDraft })
        if (!savedPrev?.success) {
          prevSaveError = savedPrev?.error?.message || '无法保存目录设置'
        }
      } catch (reason) {
        prevSaveError = reason?.message || '无法保存目录设置'
      }
    } else if (activePrevCommit) {
      const commitOutcome = await activePrevCommit.promise
      if (!commitOutcome?.ok) {
        prevSaveError = commitOutcome?.message || '无法保存目录设置'
      }
    }
    if (disposed || requestId !== selectionRequestId) return
    if (prevSaveError) {
      error.value = prevSaveError
      preserveSwitchError = true
    }
    const response = await electronApi.localization.selectClient({ clientKind: nextKind })
    if (disposed || requestId !== selectionRequestId) return
    if (!response?.success) throw new Error(response?.error?.message || '无法切换客户端版本')
    receive(response.data, { preserveError: Boolean(prevSaveError) })
  } catch (reason) {
    if (!disposed && requestId === selectionRequestId) error.value = reason.message
  } finally {
    if (!disposed && requestId === selectionRequestId) {
      switchingClient.value = false
      preserveSwitchError = false
    }
  }
}

async function run(operation, payload) {
  if (busy.value || switchingClient.value) return
  selectionRequestId++
  waiting.value = true; error.value = ''; guideActionNotice.value = ''; pendingMode.value = payload?.mode || null; pendingOperation.value = operation
  try {
    const response = await electronApi.localization[operation](payload)
    if (!response?.success) throw new Error(response?.error?.message || '汉化操作失败')
    directoryDirty.value = false
    receive(response.data)
  } catch (reason) { if (!disposed) error.value = reason.message }
  finally { if (!disposed) { waiting.value = false; pendingMode.value = null; pendingOperation.value = '' } }
}

function openResetConfirm() {
  if (busy.value || switchingClient.value || !desktop || !state.value.helperAvailable) return
  guideActionNotice.value = ''
  resetConfirmVisible.value = true
}

async function confirmResetToEnglish() {
  resetConfirmVisible.value = false
  await run('resetToEnglish', input())
}

async function recheckDiagnostic() {
  await run('scan', { ...input(), diagnosticOnly: true })
}

async function openSteamValidate() {
  if (!desktop || selectedClientKind.value !== 'steam' || typeof electronApi.localization.openSteamValidate !== 'function') return
  guideActionNotice.value = ''
  try {
    const response = await electronApi.localization.openSteamValidate()
    if (!response?.success) throw new Error(response?.error?.message || '无法唤起 Steam 客户端')
    guideActionNotice.value = '已向 Steam 发起验证请求，等待校验完成后点击「重新检测」。'
  } catch (reason) {
    guideActionNotice.value = reason?.message || '无法唤起 Steam 客户端，请手动在 Steam 库中右键流放之路 → 属性 → 已安装文件 → 验证游戏文件的完整性。'
  }
}

async function openGameDirectory() {
  if (!desktop || typeof electronApi.localization.openGameDirectory !== 'function') return
  guideActionNotice.value = ''
  const kind = selectedClientKind.value
  try {
    const response = await electronApi.localization.openGameDirectory(input())
    if (!response?.success) throw new Error(response?.error?.message || '无法打开游戏目录')
    if (kind === 'epic') {
      guideActionNotice.value = '已打开游戏安装目录，请在 Epic Games Launcher 中右键 Path of Exile → 管理 → 验证文件完整性，完成后点击「重新检测」。'
    } else {
      guideActionNotice.value = response.data?.highlightedPackCheck
        ? '已定位目录中的 PackCheck.exe，请退出游戏后运行它修复，完成后点击「重新检测」。'
        : '已打开游戏安装目录，请运行目录内的 PackCheck.exe 修复，完成后点击「重新检测」。'
    }
  } catch (reason) {
    guideActionNotice.value = reason?.message || (kind === 'epic'
      ? '无法打开游戏目录，请手动在 Epic Games Launcher 中验证游戏文件完整性。'
      : '无法打开游戏目录，请手动前往安装目录运行 PackCheck.exe。')
  }
}

async function pickDirectory() {
  if (busy.value || switchingClient.value || !desktop) return
  const kind = selectedClientKind.value
  try {
    const response = await electronApi.localization.pickDirectory({ clientKind: kind })
    if (!response?.success) throw new Error(response?.error?.message || '无法选择目录')
    if (!response.canceled) {
      const picked = String(response.gameDirectory || '').trim()
      if (typeof electronApi.localization.selectClient === 'function') {
        const requestId = ++selectionRequestId
        switchingClient.value = true
        try {
          const saved = await electronApi.localization.selectClient({ clientKind: kind, gameDirectory: picked })
          if (disposed || requestId !== selectionRequestId) return
          if (!saved?.success) throw new Error(saved?.error?.message || '所选目录与当前客户端版本不匹配')
          directoryDirty.value = false
          error.value = ''
          receive(saved.data)
        } finally {
          if (!disposed && requestId === selectionRequestId) switchingClient.value = false
        }
      } else {
        rememberedDirectories.value = { ...rememberedDirectories.value, [kind]: picked }
        gameDirectory.value = picked
        directoryDirty.value = false
        error.value = ''
      }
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
.client-directory-control { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; width: 100%; }
.client-kind-segmented { max-width: 100%; }
.mode-guide strong { color: var(--text-primary); }
p { margin: 0; color: var(--text-secondary); font-size: 13px; line-height: 1.6; }
.el-card .el-alert { margin-top: 10px; }
.directory-row { display: flex; width: 100%; gap: 12px; }
.actions { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 10px; }
.actions .el-button { margin-left: 0; }
.config-language-banner {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--el-color-warning-light-5);
  background: var(--el-color-warning-light-9);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}
.banner-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 260px;
}
.banner-copy strong {
  color: var(--el-color-warning-dark-2);
  font-size: 13px;
  line-height: 1.45;
}
.banner-copy span {
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.5;
}
.third-party-residual-card {
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--el-color-warning-light-5);
  background: var(--el-color-warning-light-9);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.residual-header strong {
  display: block;
  color: var(--el-color-warning-dark-2);
  font-size: 13px;
  line-height: 1.45;
  margin-bottom: 2px;
}
.residual-desc {
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.55;
}
.residual-signal-list {
  margin: 0;
  padding-left: 18px;
  color: var(--text-primary);
  font-size: 12px;
  line-height: 1.6;
}
.residual-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 2px;
}
.residual-actions .el-button { margin-left: 0; }
.guide-action-notice {
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.5;
}
.market-translation-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border-base); }
.market-standalone-hint { color: var(--text-secondary); font-size: 12px; }
.market-notice { color: var(--el-color-warning-dark-2); margin: 4px 0 0; font-size: 13px; }
dl { display: grid; grid-template-columns: auto 1fr auto 1fr; gap: 8px 16px; margin: 12px 0; padding: 12px; background: var(--el-fill-color-light); border-radius: 8px; font-size: 13px; }
dt { color: var(--text-secondary); }
dd { margin: 0; overflow-wrap: anywhere; }
.config-lang-warn { color: var(--el-color-warning-dark-2); font-weight: 500; }
.reset-confirm-body { display: flex; flex-direction: column; gap: 10px; }
.reset-confirm-lead { color: var(--text-primary); font-size: 13px; }
.reset-confirm-list {
  margin: 0;
  padding-left: 18px;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.65;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.reset-confirm-list strong { color: var(--text-primary); }
.reset-confirm-list code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--el-fill-color);
  color: var(--text-primary);
  font-size: 12px;
}
.reset-dialog-footer { display: flex; justify-content: flex-end; gap: 8px; }
</style>
