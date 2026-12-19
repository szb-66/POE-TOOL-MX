<template>
  <PrimaryPageShell class="price-check-page" :help-topics="helpTopics" help-title="查价帮助">
    <template #toolbar>
      <div class="price-check-toolbar-left">
        <strong>快捷查价</strong>
        <el-switch
          :model-value="store.settings.enabled"
          :loading="store.loading"
          aria-label="启用快捷查价"
          :active-text="store.settings.enabled ? '已启用' : '已关闭'"
          @change="toggleEnabled"
        />
        <span class="shortcut-label">查价快捷键</span>
        <KeyCaptureInput
          class="status-shortcut-input"
          :model-value="appSettings.globalShortcuts.priceCheck"
          placeholder="未设置"
          @change="savePriceCheckShortcut"
        />
        <el-tooltip content="配置游戏内快捷键打开查价浮层；快捷键未设置时不会触发物品捕获。" placement="top">
          <el-icon class="page-heading__help" tabindex="0" aria-label="查看查价说明"><QuestionFilled /></el-icon>
        </el-tooltip>
      </div>
      <el-button size="small" plain @click="errorLogVisible = true">错误记录（{{ store.errorCount }}）</el-button>
    </template>

    <el-collapse v-if="currentServer.id === 'international'" class="manual-query-panel">
      <el-collapse-item title="手动粘贴物品查价" name="manual">
        <ManualPriceCheckPanel />
      </el-collapse-item>
    </el-collapse>

    <el-row class="price-check-content app-grid" :gutter="16">
      <el-col :span="24"><el-card>
        <div class="status-grid">
          <div class="status-cell">
            <span class="status-label">账号</span>
            <div class="status-inline">
              <strong>{{ authText }}</strong>
              <el-button
                v-if="!account.status.authenticated"
                size="small"
                type="primary"
                plain
                @click="openAccountLoginGuide"
              >
                登录账号
              </el-button>
            </div>
          </div>
          <div class="status-cell">
            <span class="status-label">全局赛季</span>
            <el-select
              v-if="account.leagues.length > 0"
              class="status-league-select"
              size="small"
              :model-value="account.settings.league"
              :loading="account.loadingLeagues"
              placeholder="选择赛季"
              @change="handleLeagueChange"
            >
              <el-option
                v-for="item in account.leagues"
                :key="item.id"
                :label="item.name || item.id"
                :value="item.id"
              />
            </el-select>
            <div v-else class="status-inline">
              <strong>{{ leagueText }}</strong>
              <el-button
                v-if="account.status.authenticated"
                size="small"
                plain
                :loading="account.loadingLeagues"
                @click="refreshLeagues"
              >
                加载赛季
              </el-button>
            </div>
          </div>
          <div class="status-cell">
            <span class="status-label">交易目录</span>
            <strong>{{ catalogText }}</strong>
          </div>
        </div>
        <div v-if="catalogIssue" class="configuration-correction-alert">
          <el-alert :title="catalogIssue" type="warning" :closable="false" show-icon />
          <el-button plain :loading="store.loading" @click="retryCatalog">重试官方目录</el-button>
        </div>
        <div v-if="store.error" class="price-check-error configuration-correction-alert">
          <el-alert :title="store.error" type="error" :closable="false" show-icon />
          <el-button v-if="priceCorrectionIssue" type="warning" plain @click="openPriceCorrection">
            重新配置
          </el-button>
          <el-button v-else plain @click="errorLogVisible = true">查看错误记录</el-button>
        </div>
        <div class="analysis-rules-strip">
          <AnalysisRulesStatusCard compact />
        </div>
        </el-card></el-col>

        <el-col :xs="24" :md="16"><el-card>
      <template #header><strong>查询设置</strong></template>
      <el-form label-width="140px">
        <el-form-item label="立即查价">
          <el-switch
            :model-value="store.settings.queryImmediately"
            :active-text="`${priceCheckShortcutText} 后立即查询`"
            inactive-text="确认后手动查询"
            @change="value => changeSetting('queryImmediately', value)"
          />
          <span class="inline-hint">关闭时，已设置的查价快捷键仍会读取物品并打开浮窗，点击“搜索”后才访问官方接口</span>
        </el-form-item>
        <el-form-item label="在线状态">
          <el-select :model-value="store.settings.status" @change="value => changeSetting('status', value)">
            <el-option label="在线可交易" value="available" />
            <el-option label="即时购买" value="instant" />
            <el-option label="包含离线" value="any" />
          </el-select>
        </el-form-item>
        <el-form-item label="挂单时间">
          <el-select :model-value="store.settings.listed" @change="value => changeSetting('listed', value)">
            <el-option label="所有时间" value="any" />
            <el-option label="1 天内" value="1day" />
            <el-option label="3 天内" value="3days" />
            <el-option label="1 周内" value="1week" />
            <el-option label="2 周内" value="2weeks" />
            <el-option label="1 月内" value="1month" />
            <el-option label="2 月内" value="2months" />
          </el-select>
        </el-form-item>
        <el-form-item label="通货">
          <el-select :model-value="store.settings.currency" @change="value => changeSetting('currency', value)">
            <el-option label="任意" value="any" />
            <el-option label="混沌石" value="chaos" />
            <el-option label="神圣石" value="divine" />
            <el-option label="混沌石或神圣石" value="chaos_divine" />
          </el-select>
        </el-form-item>
        <el-form-item label="词缀初始勾选">
          <el-select :model-value="store.settings.initialSelection" @change="value => changeSetting('initialSelection', value)">
            <el-option label="自动" value="auto" />
            <el-option label="全部" value="all" />
            <el-option label="无" value="none" />
          </el-select>
        </el-form-item>
        <el-form-item label="手动 DC 参考值">
          <div class="dc-rate-field">
            <div class="dc-rate-controls">
              <el-input-number
                :model-value="store.settings.manualDcRate"
                :min="0"
                :max="1000000"
                :step="10"
                @change="value => changeSetting('manualDcRate', value)"
              />
              <el-checkbox
                :model-value="store.settings.manualDcRateOverride"
                :disabled="!(store.settings.manualDcRate > 0) && !store.settings.manualDcRateOverride"
                @change="value => changeSetting('manualDcRateOverride', Boolean(value))"
              >优先使用手动值</el-checkbox>
              <el-button
                v-if="currentServer.id === 'cn'"
                size="small"
                plain
                :icon="Refresh"
                :loading="store.samplingDcRate"
                @click="sampleCurrentLeagueDcRate"
              >按当前赛季采样 D:C</el-button>
            </div>
            <div class="dc-rate-meta">
              <el-tag v-if="effectiveDcRateText" size="small" :type="effectiveDcRateTagType" effect="plain">
                {{ effectiveDcRateText }}
              </el-tag>
              <span class="dc-rate-hint" :class="{ 'is-permanent': isPermanentLeague }">
                {{ dcRateHintText }}
              </span>
            </div>
          </div>
        </el-form-item>
        <el-form-item label="合并重复挂单">
          <el-switch
            :model-value="store.settings.collapseListings"
            @change="value => changeSetting('collapseListings', value)"
          />
        </el-form-item>
        <el-form-item label="价格分布自动抓取">
          <el-switch
            :model-value="store.settings.autoLoadDistribution"
            active-text="自动抓满（最多 100 条）"
            inactive-text="仅抓首轮（按需手动）"
            @change="value => changeSetting('autoLoadDistribution', value)"
          />
          <span class="inline-hint">关闭后切换到价格分布时保留首轮样本，可手动继续抓取，有助于减少官方接口请求并降低限流风险</span>
        </el-form-item>
      </el-form>
      <p class="muted">当“词缀初始勾选”为“自动”时，点击浮窗“搜索”会自动按品类学习勾选偏好；也可以在浮窗内通过小图钉或右键菜单手动固定。</p>
        </el-card></el-col>

        <el-col :xs="24" :md="8"><el-card>
      <template #header><strong>使用说明与诊断</strong></template>
      <ol class="instructions">
        <li>登录{{ currentServer.label }}账号、选择全局赛季，在顶部录入查价快捷键。</li>
        <li v-if="appSettings.globalShortcuts.priceCheck">开启查价器后，将鼠标悬停在游戏物品上，按 {{ priceCheckShortcutText }} 即可查价。</li>
        <li v-else>点击上方快捷键输入框录制顺手的查价快捷键（如 Ctrl+D），开启查价器后悬停物品按键即可使用。</li>
        <li>助手发送 Ctrl+C 读取物品详细文本；“立即查价”关闭时，请在浮窗确认条件后点击“搜索”。</li>
      </ol>
      <p class="muted">查价报错会记录在页顶的“错误记录”入口中，可一键复制报错信息和物品完整文本。</p>
      <el-tag :type="catalogTagType">{{ catalogStateText }}</el-tag>
        </el-card></el-col>

        <el-col :span="24">
          <PriceCheckHabitsCard />
        </el-col>
      </el-row>

    <PriceCheckErrorLogDialog v-model="errorLogVisible" />
  </PrimaryPageShell>
</template>

<script setup>
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import ManualPriceCheckPanel from './ManualPriceCheckPanel.vue'
import PriceCheckErrorLogDialog from './PriceCheckErrorLogDialog.vue'
import PriceCheckHabitsCard from './PriceCheckHabitsCard.vue'
import AnalysisRulesStatusCard from '@/components/common/AnalysisRulesStatusCard.vue'
import KeyCaptureInput from '@/components/common/KeyCaptureInput.vue'
import { currentServer } from '../../utils/serverContext.js'
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { QuestionFilled, Refresh } from '@element-plus/icons-vue'
import { isPermanentLeagueName } from '../../../shared/priceCheckMetadata.js'
import { resolveDisplayDcRate } from '../../utils/priceCheckSettings.js'
import { CRAFTING_TOPICS, moduleHelpTopicsById } from '@/domains/help/helpContent.js'
import { usePriceCheckStore } from '@/stores/priceCheck'
import { usePoeAccountStore } from '@/stores/poeAccount'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { commitGlobalShortcut } from '@/utils/scriptService'
import { runWithConfigurationGuide } from '@/domains/configurationGuide/configurationGuideStore.js'
import { collectPriceCheckConfigurationIssues, CONFIGURATION_ACTIONS, CONFIGURATION_MODULES } from '@/domains/configurationGuide/configurationIssues.js'
import { configurationIssueFromFailure } from '@/domains/configurationGuide/configurationFailures.js'
import { openConfigurationCorrectionGuide } from '@/domains/configurationGuide/configurationCorrection.js'

const CRAFTING_PRICE_CHECK_TOPIC = CRAFTING_TOPICS.find(topic => topic.id === 'crafting-price-check')
const helpTopics = [...moduleHelpTopicsById('price-check'), CRAFTING_PRICE_CHECK_TOPIC].filter(Boolean)

const store = usePriceCheckStore()
const account = usePoeAccountStore()
const appSettings = useSettingsStore()
const errorLogVisible = ref(false)
const statusReadError = ref('')

const authText = computed(() => account.status.authenticated ? account.status.accountName : '未登录')
const leagueText = computed(() => account.leagues.find(item => item.id === account.settings.league)?.name || account.settings.league || '未设置')
const isPermanentLeague = computed(() => isPermanentLeagueName(account.settings.league))
const effectiveDcRate = computed(() => resolveDisplayDcRate({
  statusDcRate: store.dcRate,
  league: account.settings.league,
  manualDcRate: store.settings.manualDcRate,
  manualDcRateOverride: store.settings.manualDcRateOverride
}))
const effectiveDcRateTagType = computed(() => {
  const source = effectiveDcRate.value?.source
  if (source === 'trade-sample') return 'success'
  if (source === 'manual') return 'warning'
  if (source === 'poecurrency.top') return 'info'
  return 'info'
})
const effectiveDcRateText = computed(() => {
  const dc = effectiveDcRate.value
  const val = Number(dc?.value)
  if (!(val > 0)) return isPermanentLeague.value ? '当前永久区未设置 D:C' : ''
  const sourceLabel = ({
    'trade-sample': '本服采样',
    manual: '手动',
    'poecurrency.top': '第三方当前赛季'
  })[dc.source] || '缓存'
  const leaguePart = dc.source === 'trade-sample' && dc.league ? ` · ${dc.league}` : ''
  const timePart = dc.updatedAt ? ` · ${formatDcTime(dc.updatedAt)}` : ''
  return `当前生效：1D ≈ ${val}C（${sourceLabel}${leaguePart}${timePart}）`
})
const dcRateHintText = computed(() => {
  if (currentServer.id !== 'cn') {
    return '0 表示不启用；填写后勾选“优先使用手动值”可按需覆盖自动换算'
  }
  if (isPermanentLeague.value) {
    return '当前为永久区，poecurrency.top 仅提供当前赛季区自动行情，不会覆盖永久区；可点击“按当前赛季采样 D:C”或手动填写'
  }
  return 'poecurrency.top 自动行情仅对应当前赛季区；勾选“优先使用手动值”或点击采样可覆盖，0 表示不启用手动值'
})
function formatDcTime(iso) {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const dt = new Date(ms)
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(dt.getHours())}:${pad(dt.getMinutes())}`
}
const priceCheckShortcutText = computed(() => appSettings.globalShortcuts.priceCheck || '未设置')
const catalogVersionLabel = computed(() => {
  const raw = String(store.catalog?.gameVersion || '').trim()
  if (!raw) return '内置目录'
  if (raw === 'live') return '官网实时快照'
  return raw
})
const catalogText = computed(() => store.catalog
  ? `${catalogVersionLabel.value} · ${store.catalog.counts?.stats || 0} 词缀`
  : store.status || statusReadError.value ? '不可用' : '读取中')
const catalogStateText = computed(() => {
  if (!store.catalog) return statusReadError.value || (store.status ? '交易目录不可用' : '正在读取交易目录')
  if (store.catalog.degraded) return '当前使用内置交易目录'
  if (store.catalog.stale) return '交易目录可能已过期'
  return '官方交易目录可用'
})
const catalogIssue = computed(() => {
  if (!store.catalog) return store.status || statusReadError.value ? catalogStateText.value : ''
  return store.catalog.warning || (store.catalog.degraded || store.catalog.stale ? catalogStateText.value : '')
})
const catalogTagType = computed(() => catalogIssue.value ? 'warning' : store.catalog ? 'success' : 'info')
const priceCorrectionIssue = computed(() => configurationIssueFromFailure({
  moduleId: CONFIGURATION_MODULES.priceCheck,
  actionId: CONFIGURATION_ACTIONS.capture,
  ...store.failure
}))

function openPriceCorrection() {
  const failure = store.failure
  openConfigurationCorrectionGuide({
    onComplete: () => {
      if (store.failure !== failure) return
      store.error = ''
      store.failure = null
    },
    moduleId: CONFIGURATION_MODULES.priceCheck,
    actionId: CONFIGURATION_ACTIONS.capture,
    title: `重新配置${currentServer.label}查价`,
    failure,
    collect: () => collectPriceCheckConfigurationIssues({
      actionId: CONFIGURATION_ACTIONS.capture,
      authenticated: store.authenticated,
      league: store.league
    })
  })
}

async function toggleEnabled(enabled) {
  try {
    const result = await store.setEnabled(enabled)
    if (result?.configurationRequired) return
    ElMessage.success(enabled ? '查价器已启用' : '查价器已关闭')
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function changeSetting(key, value) {
  const result = await store.updateSetting(key, value)
  if (!result.success) ElMessage.error(result.error || '查价设置同步失败')
}

async function sampleCurrentLeagueDcRate() {
  try {
    const data = await store.sampleDcRate()
    const value = data?.dcRate?.value
    const sampleCount = data?.sampled?.sampleCount
    const leagueName = data?.sampled?.league || leagueText.value
    ElMessage.success(
      sampleCount
        ? `已采样「${leagueName}」D:C 比：1D ≈ ${value}C（有效样本 ${sampleCount} 条）`
        : `已采样「${leagueName}」D:C 比：1D ≈ ${value}C`
    )
  } catch (error) {
    ElMessage.error(error?.message || '采样当前赛季 D:C 失败')
  }
}

async function retryCatalog() {
  try {
    await store.retryCatalog()
    statusReadError.value = ''
    if (!catalogIssue.value) ElMessage.success('官方交易目录已更新')
  } catch (error) {
    ElMessage.error(error.message)
  }
}

function openAccountLoginGuide() {
  runWithConfigurationGuide({
    moduleId: CONFIGURATION_MODULES.priceCheck,
    actionId: CONFIGURATION_ACTIONS.capture,
    title: `登录${currentServer.label}官网账号`,
    continueLabel: '完成',
    closeOnly: true,
    completeSubtitle: '账号与赛季已就绪，点击“完成”关闭弹窗即可返回查价页。',
    collect: () => collectPriceCheckConfigurationIssues({
      actionId: CONFIGURATION_ACTIONS.capture,
      authenticated: account.status.authenticated,
      league: account.settings.league
    })
  })
}

async function handleLeagueChange(leagueId) {
  try {
    await account.setLeague(leagueId)
    ElMessage.success(`全局赛季已切换为 ${leagueText.value}`)
  } catch (error) {
    ElMessage.error(error?.message || '切换赛季失败')
  }
}

async function refreshLeagues() {
  try {
    await account.refreshLeagues()
  } catch (error) {
    ElMessage.error(error?.message || '加载赛季列表失败')
  }
}

async function savePriceCheckShortcut(value) {
  try {
    const saved = await commitGlobalShortcut('priceCheck', value)
    await store.syncRuntime({ shortcut: saved || '' }).catch(() => {})
    ElMessage.success(saved ? `查价快捷键已设置为 ${saved}` : '查价快捷键已清空')
  } catch (error) {
    ElMessage.error(error?.message || '更新查价快捷键失败')
  }
}

onMounted(() => {
  store.refreshStatus().catch(error => {
    statusReadError.value = error?.message || '读取交易目录失败'
  })
  store.refreshErrorLog().catch(() => {})
  store.refreshHabits().catch(() => {})
  if (account.status.authenticated && account.leagues.length === 0) {
    account.refreshLeagues().catch(() => {})
  }
})
</script>

<style scoped lang="less">
.price-check-content > .el-col { display: flex; }
.price-check-content > .el-col > .el-card { width: 100%; }
.price-check-toolbar-left { display: flex; align-items: center; gap: 8px; }
.page-heading__help { color: var(--el-text-color-secondary); cursor: help; }
.manual-query-panel {
  margin-bottom: 16px;
  padding: 0 16px;
  border: 1px solid var(--border-base);
  border-radius: 10px;
  background: var(--surface-1);
  --el-collapse-header-bg-color: transparent;
  --el-collapse-content-bg-color: transparent;
  --el-collapse-header-height: 42px;
  :deep(.el-collapse-item__header) { color: var(--brand-color); font-weight: 600; border: 0; }
  :deep(.el-collapse-item__wrap) { border: 0; }
}
.shortcut-label { margin-left: 8px; padding-left: 16px; border-left: 1px solid var(--border-base); color: var(--text-secondary); font-size: 13px; }
.status-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; overflow-wrap: anywhere; }

.muted { color: var(--el-text-color-secondary); }
.status-grid .status-cell { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.status-grid .status-label { color: var(--el-text-color-secondary); font-size: 13px; }
.status-grid .status-inline { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-height: 28px; }
.status-league-select { width: 100%; max-width: 200px; }
.status-shortcut-input { width: clamp(150px, 18vw, 200px); }
.analysis-rules-strip { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--el-border-color-lighter, var(--border-base)); }
.configuration-correction-alert { margin-top: 12px; display: flex; align-items: center; gap: 10px; }
.configuration-correction-alert :deep(.el-alert) { min-width: 0; flex: 1; }
.price-check-content .el-form .el-select { width: 280px; }
.inline-hint { display: block; flex-basis: 100%; line-height: 1.6; margin-top: 4px; color: var(--el-text-color-secondary); font-size: 12px; }
.dc-rate-field { display: flex; flex-direction: column; gap: 8px; width: 100%; }
.dc-rate-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 14px; }
.dc-rate-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; line-height: 1.5; }
.dc-rate-hint { color: var(--el-text-color-secondary); font-size: 12px; }
.dc-rate-hint.is-permanent { color: var(--el-color-warning); }
.instructions { margin: 0 0 16px; padding-left: 22px; line-height: 1.9; }
</style>
