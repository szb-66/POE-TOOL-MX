<template>
  <PrimaryPageShell
    class="stash-valuation-page"
    :help-topics="pageHelpTopics"
    help-title="仓库资产帮助"
  >
    <template #toolbar>
      <el-tag v-if="store.effectiveChaosPerDivine > 0" type="warning" effect="plain" size="small" class="rate-badge mono-num">
        1 D ≈ {{ Math.round(store.effectiveChaosPerDivine) }} C
      </el-tag>
      <el-radio-group
        :model-value="store.preferences.displayUnit"
        size="small"
        @change="onUnitChange"
      >
        <el-radio-button value="divine">按 D 显示</el-radio-button>
        <el-radio-button value="chaos">按 C 显示</el-radio-button>
      </el-radio-group>
      <div v-if="store.auth.authenticated && store.league" class="status-bar__actions">
        <el-button
          v-if="store.scanning"
          type="danger"
          plain
          @click="store.cancelScan"
        >
          取消扫描
        </el-button>
        <el-button
          :loading="store.refreshingPrices"
          :disabled="store.scanning"
          @click="onRefreshPrices"
        >
          刷新行情
        </el-button>
        <el-button
          v-if="!store.scanning"
          type="primary"
          :disabled="store.refreshingPrices"
          @click="onStartScan"
        >
          刷新仓库并估价
        </el-button>
      </div>
    </template>

          <el-alert
            v-if="store.error"
            type="error"
            :closable="true"
            show-icon
            :title="`${store.error.code || 'ERROR'}：${store.error.message}`"
            @close="store.error = null"
          />

          <el-card shadow="never" class="status-bar-card">
            <div class="status-bar">
              <div class="status-bar__info">
                <el-tag :type="store.auth.authenticated ? 'success' : 'info'">
                  {{ store.auth.authenticated ? `${store.serverLabel} · ${store.auth.accountName}` : `未登录${store.serverLabel}账号` }}
                </el-tag>
                <el-tag v-if="store.auth.authenticated" :type="store.league ? 'primary' : 'warning'" effect="plain">
                  {{ store.league ? `赛季：${currentLeagueLabel}` : '未选择赛季' }}
                </el-tag>
                <span v-if="store.latestSnapshot?.createdAt" class="muted">
                  上次盘点：{{ formatTime(store.latestSnapshot.createdAt) }}
                </span>
                <span v-if="store.priceStatus?.updatedAt" class="muted status-bar__source">
                  行情更新：{{ formatTime(store.priceStatus.updatedAt) }}
                  <el-tooltip placement="top" :content="priceSourceTooltip">
                    <el-icon class="source-info-icon" aria-label="行情数据源说明"><InfoFilled /></el-icon>
                  </el-tooltip>
                </span>
                <span v-else class="muted status-bar__source">
                  数据源：{{ store.priceSourceLabel }}
                  <el-tooltip placement="top" :content="priceSourceTooltip">
                    <el-icon class="source-info-icon" aria-label="行情数据源说明"><InfoFilled /></el-icon>
                  </el-tooltip>
                </span>
              </div>
              <div v-if="!store.auth.authenticated || !store.league" class="status-bar__actions">
                <el-button
                  type="primary"
                  plain
                  @click="goAccountSettings"
                >
                  前往账号与赛季设置
                </el-button>
              </div>
            </div>

            <div v-if="store.scanning && store.progress" class="scan-progress">
              <div class="scan-progress__text">
                <span>{{ progressText }}</span>
                <span v-if="store.progress.waitSeconds > 0" class="rate-wait-pill">
                  限流安全等待约 {{ store.progress.waitSeconds }} 秒
                </span>
              </div>
              <el-progress :percentage="progressPercentage" :stroke-width="6" :show-text="false" />
            </div>

            <el-alert
              v-if="snapshotWarnings.length"
              class="warning-strip"
              type="warning"
              :closable="false"
              show-icon
              :title="`部分行情分类拉取提示（不影响已成功分类）：${snapshotWarnings.slice(0, 3).join('；')}`"
            />
          </el-card>

          <template v-if="store.auth.authenticated && store.league">
            <!-- 仓库页选择（可折叠） -->
            <el-card shadow="never" class="tab-selector-card" :class="{ 'is-collapsed': !tabsExpanded }">
              <template #header>
                <div class="tab-selector-header">
                  <button type="button" class="tab-selector-header__left" :aria-expanded="tabsExpanded" @click="tabsExpanded = !tabsExpanded">
                    <strong>统计仓库页</strong>
                    <el-tag size="small" effect="plain">
                      已选 {{ selectedSupportedCount }} 页
                      <template v-if="supportedTabsCount > 0"> / 共 {{ supportedTabsCount }} 页可用</template>
                    </el-tag>
                    <span class="selector-toggle">{{ tabsExpanded ? '收起' : '展开选择' }}</span>
                  </button>
                  <div class="tab-selector-header__actions">
                    <el-button size="small" :loading="store.loadingTabs" :disabled="store.scanning" @click="onLoadTabs">
                      {{ store.tabs.length ? '刷新仓库页列表' : '拉取仓库页列表' }}
                    </el-button>
                    <template v-if="store.tabs.length">
                      <el-button size="small" :disabled="store.scanning" @click="store.selectRecommendedTabs">智能预选专精页</el-button>
                      <el-button size="small" :disabled="store.scanning" @click="store.selectAllSupportedTabs">全选受支持页</el-button>
                      <el-button size="small" :disabled="store.scanning" @click="store.clearSelectedTabs">清空</el-button>
                    </template>
                  </div>
                </div>
              </template>

              <div v-show="tabsExpanded" class="tab-selector-body">
                <template v-if="store.tabs.length">
                  <el-checkbox-group
                    :model-value="store.preferences.selectedTabIds"
                    class="tab-grid"
                    @change="store.updateSelectedTabs"
                  >
                    <div
                      v-for="tab in store.tabs"
                      :key="tab.id"
                      class="tab-pill"
                      :class="{
                        'is-selected': selectedSet.has(String(tab.id)),
                        'is-disabled': !tab.supported
                      }"
                    >
                      <el-tooltip
                        :disabled="tab.supported"
                        :content="tab.unsupportedReason || '暂不支持读取该类型仓库页'"
                        placement="top"
                      >
                        <el-checkbox :value="String(tab.id)" :disabled="!tab.supported || store.scanning">
                          <span class="tab-pill__inner">
                            <span class="tab-color-dot" :style="{ backgroundColor: tab.colour || '#6b7280' }" />
                            <span class="tab-pill__name">{{ tab.name }}</span>
                            <el-tag size="small" effect="plain" :type="tab.supported ? (tab.recommended ? 'success' : 'info') : 'warning'">
                              {{ tab.typeLabel }}
                            </el-tag>
                            <el-tag v-if="tab.removeOnly" size="small" type="info" effect="plain">只读</el-tag>
                          </span>
                        </el-checkbox>
                      </el-tooltip>
                    </div>
                  </el-checkbox-group>
                  <p v-if="hasUnsupportedTabs" class="muted tab-hint">
                    提示：地图专精页、暗金专精页因官网旧版仓库接口结构限制暂无法读取子页物品，已自动置灰；普通/高级/大仓页及通货、精华、碎片、命运卡、地心、枯疫、惊悸页均可完整读取。
                  </p>
                </template>
                <div v-else class="empty-tabs-hint muted">
                  点击右上角「拉取仓库页列表」勾选需要统计的仓库页，或直接点击「刷新仓库并估价」自动智能预选常用专精页。
                </div>
              </div>
            </el-card>

            <!-- 4 列资产总览 KPI 卡 -->
            <el-row v-if="store.latestSnapshot" class="app-grid kpi-grid" :gutter="16">
              <el-col :xs="24" :sm="12" :lg="6">
                <el-card shadow="never" class="kpi-card kpi-card--primary">
                  <div class="kpi-card__label">
                    <span>合计预估总值</span>
                    <el-tag v-if="store.preferences.excludeEstimated" size="small" type="info" effect="plain">已排除粗估</el-tag>
                  </div>
                  <div class="kpi-card__value mono-num">{{ formatPrimary(store.summary.totalChaos) }}</div>
                  <div class="kpi-card__sub muted mono-num">
                    <span>{{ formatSecondary(store.summary.totalChaos) }}</span>
                    <span v-if="store.summary.filteredOutDustCount > 0">
                      · 已过滤 {{ store.summary.filteredOutDustCount }} 种低价杂物
                    </span>
                  </div>
                </el-card>
              </el-col>

              <el-col :xs="24" :sm="12" :lg="6">
                <el-card shadow="never" class="kpi-card">
                  <div class="kpi-card__label">
                    <span>精确估价总值</span>
                    <el-tag size="small" type="success" effect="plain">高流动性</el-tag>
                  </div>
                  <div class="kpi-card__value mono-num">{{ formatPrimary(store.summary.exactChaos) }}</div>
                  <div class="kpi-card__sub muted mono-num">
                    {{ formatSecondary(store.summary.exactChaos) }} · 通货/精华/碎片/命运卡等
                  </div>
                </el-card>
              </el-col>

              <el-col :xs="24" :sm="12" :lg="6">
                <el-card shadow="never" class="kpi-card">
                  <div class="kpi-card__label">
                    <span>粗估参考总值</span>
                  </div>
                  <div class="kpi-card__value mono-num" :class="{ 'is-muted-value': store.preferences.excludeEstimated }">
                    {{ formatPrimary(store.summary.estimatedChaos) }}
                  </div>
                  <div class="kpi-card__sub muted">
                    暗金/宝石/地图（{{ store.summary.estimatedCount }} 种）· 仅供参考
                  </div>
                </el-card>
              </el-col>

              <el-col :xs="24" :sm="12" :lg="6">
                <el-card shadow="never" class="kpi-card kpi-card--clickable" @click="store.activeView = 'snapshots'">
                  <div class="kpi-card__label">
                    <span>较上次快照变化</span>
                    <el-tag size="small" type="info" effect="plain">{{ store.snapshots.length }} 条快照</el-tag>
                  </div>
                  <div
                    v-if="store.latestDeltaVsPrevious"
                    class="kpi-card__value mono-num"
                    :class="deltaClass(store.latestDeltaVsPrevious.deltaChaos)"
                  >
                    {{ formatSignedPrimary(store.latestDeltaVsPrevious.deltaChaos) }}
                  </div>
                  <div v-else class="kpi-card__value muted">—</div>
                  <div class="kpi-card__sub muted">
                    <template v-if="store.latestDeltaVsPrevious">
                      对比 {{ formatTime(store.latestDeltaVsPrevious.previousCreatedAt) }} · 点击查看明细
                    </template>
                    <template v-else>
                      再次盘点后自动计算净增减
                    </template>
                  </div>
                </el-card>
              </el-col>
            </el-row>

            <!-- 高价底材待核价紧凑高亮提示 -->
            <div v-if="store.latestSnapshot && store.pendingBaseCount > 0" class="pending-base-banner">
              <div class="pending-base-banner__text">
                <el-tag size="small" type="warning" effect="dark">高价底材</el-tag>
                <span>
                  发现 <strong class="mono-num">{{ store.pendingBaseStackCount }}</strong> 件高价底材待核价（未计入总资产，点击「查实价」后自动计入）
                </span>
              </div>
              <el-button
                size="small"
                :type="isFilteringPendingBases ? 'default' : 'warning'"
                :plain="!isFilteringPendingBases"
                @click="store.togglePendingBasesFilter"
              >
                {{ isFilteringPendingBases ? '显示全部物品' : '一键筛选待核价底材' }}
              </el-button>
            </div>

            <!-- 内容视图切换 -->
            <div class="view-switcher-bar">
              <el-radio-group v-model="store.activeView">
                <el-radio-button value="items">
                  明细清单 ({{ store.summary.totalItemTypes }})
                </el-radio-button>
                <el-radio-button v-if="store.supportsSellComparison" value="sell-comparison">
                  <template v-if="store.sellComparisonMode === 'cn_orderbook'">
                    盘口风险
                    <template v-if="store.sellComparisonSummary.riskCount > 0">
                      ({{ store.sellComparisonSummary.riskCount }})
                    </template>
                  </template>
                  <template v-else>
                    出售建议
                    <template v-if="store.sellComparisonSummary.actionableCount > 0">
                      ({{ store.sellComparisonSummary.actionableCount }})
                    </template>
                  </template>
                </el-radio-button>
                <el-radio-button value="breakdown">
                  占比分布
                </el-radio-button>
                <el-radio-button value="snapshots">
                  快照对比 ({{ store.snapshots.length }})
                </el-radio-button>
              </el-radio-group>
              <div class="estimate-choice muted">
                <span>粗估参考项</span>
                <el-switch
                  :model-value="store.preferences.excludeEstimated"
                  active-text="排除"
                  inactive-text="计入"
                  aria-label="总价排除仅供参考项"
                  @change="onToggleExcludeEstimated"
                />
              </div>
              <div v-if="store.summary.unpricedCount || store.summary.overriddenCount || store.summary.excludedCount" class="view-switcher-meta muted">
                <span v-if="store.summary.unpricedCount > 0">未计价 {{ store.summary.unpricedCount }} 种</span>
                <span v-if="store.summary.overriddenCount > 0">· 手动改价 {{ store.summary.overriddenCount }} 种</span>
                <span v-if="store.summary.excludedCount > 0">· 已剔除 {{ store.summary.excludedCount }} 种</span>
              </div>
            </div>

            <template v-if="store.latestSnapshot || store.activeView === 'snapshots'">
              <ValuationItemTable v-if="store.activeView === 'items'" />
              <ValuationSellComparisonPanel v-else-if="store.supportsSellComparison && store.activeView === 'sell-comparison'" />
              <ValuationBreakdownPanel v-else-if="store.activeView === 'breakdown'" />
              <ValuationSnapshotDiffPanel v-else />
            </template>
            <el-card v-else-if="!store.scanning" shadow="never">
              <span class="muted">选好仓库页后，点击顶部「刷新仓库并估价」开始盘点。</span>
            </el-card>
          </template>
  </PrimaryPageShell>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { InfoFilled } from '@element-plus/icons-vue'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import { useStashValuationStore } from '@/stores/stashValuation.js'
import { formatCurrencyAmount } from '../../../shared/stashValuation.js'
import ValuationItemTable from './components/ValuationItemTable.vue'
import ValuationSellComparisonPanel from './components/ValuationSellComparisonPanel.vue'
import ValuationBreakdownPanel from './components/ValuationBreakdownPanel.vue'
import ValuationSnapshotDiffPanel from './components/ValuationSnapshotDiffPanel.vue'

const router = useRouter()
const store = useStashValuationStore()
const tabsExpanded = ref(false)

const pageHelpTopics = computed(() => ([
  {
    id: 'stash-valuation-overview',
    title: '仓库资产盘点与估价口径',
    summary: '双服统一读取所选仓库页并按分类、仓库页与历史快照统计净值。',
    blocks: [
      {
        type: 'paragraph',
        text: store.isInternational
          ? '国际服行情来自 poe.ninja（本地缓存 15 分钟），覆盖通货交易所 15 类标准品与暗金/宝石/地图/星团等仓库物品。'
          : '国服大宗通货来自清洗后的浮士德盘口快照，暗金/命运卡/地图/宝石来自国服匿名查价聚合。永久区、专家与无情赛季会自动隔离挑战赛季通货快照，避免跨区污染。'
      },
      {
        type: 'list',
        items: [
          '精确估价：通货、精华、碎片、圣甲虫、命运卡、化石、圣油等高流动性标准品。',
          '粗估参考：暗金、宝石、地图、星团等受词缀/卷轴影响的品类，可在顶部一键排除。',
          '未计价标准品：双服均支持点击「查实价」直查本服市集，去极值回填本地覆盖价；也可以随时「改价」或「剔除」。'
        ]
      }
    ]
  },
  {
    id: 'stash-valuation-sell-advice',
    title: store.isInternational ? '出售建议说明' : '盘口风险说明',
    summary: store.isInternational
      ? '对比 poe.ninja 卖神圣石（D）与卖混沌石（C）双交易对价差与 24h 成交额风控。'
      : '基于浮士德买卖盘口识别买单压价、卖单虚高、盘口倒挂、盘口偏薄与无买单等异常风险。',
    blocks: [
      {
        type: 'list',
        items: store.isInternational
          ? [
              '点击「分析出售差价」按需拉取 C/D 双交易对，支持微调参考 D:C 汇率实时重算。',
              '24h 成交额低于风控线的一侧会自动拦截防坑，持仓不足 1 D 的高价项会标注「攒够 N 个卖 D」。',
              '勾选待售清单可实时合计本次变现预计到手 D + C 与相对盲卖多赚差价。'
            ]
          : [
              '基于国服价格库已清洗的浮士德买一价（秒卖）与卖一价（挂单）即时检测，自动标出异常盘口。',
              '重点识别 5 类盘口风险：买单压价过深（勿直接秒卖）、卖单虚高（参考买一）、盘口倒挂（慎交易）、盘口偏薄（深度不足 2/5）与仅可挂单（无买单）。',
              '买卖价差处于正常区间且深度充足的物品标记为「正常」，中性展示不告警，可按需选择秒卖或挂单。'
            ]
      }
    ]
  },
  {
    id: 'stash-valuation-trend-and-snapshots',
    title: '7日涨跌与历史快照对比',
    summary: '理解 7 日涨跌数据来源与本地盘点净值走势。',
    blocks: [
      {
        type: 'list',
        items: [
          '每次执行「刷新仓库并估价」自动归档一条本地快照（按赛季保留最近 60 条），在「快照对比」可查看净值走势、增减明细与每小时效率。',
          '国际服「7日涨跌」直接来自 poe.ninja 历史曲线；国服「7日涨跌」在后端累积满 7 天完整历史快照后自动下发展示，未满观察窗期间显示「—」绝不估算造假。'
        ]
      }
    ]
  }
]))

onMounted(async () => {
  await store.init()
  if (store.auth.authenticated && store.league && !store.latestSnapshot && !store.tabs.length) {
    tabsExpanded.value = true
  }
})

const currentLeagueLabel = computed(() => (
  store.leagues.find((entry) => entry.id === store.league)?.name || store.league
))

const selectedSet = computed(() => new Set((store.preferences.selectedTabIds || []).map(String)))
const supportedTabsCount = computed(() => store.tabs.filter((tab) => tab.supported).length)
const selectedSupportedCount = computed(() => {
  if (!store.tabs.length) return (store.preferences.selectedTabIds || []).length
  return store.tabs.filter((tab) => tab.supported && selectedSet.value.has(String(tab.id))).length
})
const hasUnsupportedTabs = computed(() => store.tabs.some((tab) => !tab.supported))
const isFilteringPendingBases = computed(() => (
  store.activeView === 'items' && store.confidenceFilter === 'pendingBase'
))

const snapshotWarnings = computed(() => (
  store.latestSnapshot?.warnings?.length
    ? store.latestSnapshot.warnings
    : (store.priceStatus?.warnings || [])
))

const progressPercentage = computed(() => {
  const p = store.progress
  if (!p) return 0
  if (p.phase === 'done') return 100
  const total = Math.max(1, Number(p.total) || 1)
  const current = Math.min(total, Math.max(0, Number(p.current) || 0))
  if (p.phase === 'prices') return Math.round((current / total) * 25)
  if (p.phase === 'fetching-tab' || p.phase === 'rate-limit-wait') {
    return Math.min(95, 25 + Math.round((current / total) * 70))
  }
  if (p.phase === 'valuating') return 98
  return 0
})

const priceSourceTooltip = computed(() => {
  const updated = store.priceStatus?.updatedAt ? `最近更新：${formatTime(store.priceStatus.updatedAt)}` : '尚未拉取远程快照'
  if (store.isInternational) {
    return `国际服行情来自 poe.ninja（本地缓存 15 分钟）。${updated}`
  }
  return `国服大宗通货来自清洗后的浮士德盘口快照，暗金/卡片/地图/宝石来自国服匿名查价聚合；未计价标准品可点击「查实价」直查本服市集。${updated}`
})

const progressText = computed(() => {
  const p = store.progress
  if (!p) return '正在准备扫描...'
  if (p.phase === 'prices') return `正在拉取${store.priceSourceLabel}行情 (${p.current || 0}/${p.total || 1}) ${p.detail || ''}`
  if (p.phase === 'fetching-tab') return `正在读取仓库页 (${p.current}/${p.total})：${p.tabName || ''}`
  if (p.phase === 'rate-limit-wait') return `已读取 ${p.current}/${p.total} 页，按官网限流策略等待中...`
  if (p.phase === 'valuating') return '正在匹配全量行情并汇总资产...'
  return '处理中...'
})

function goAccountSettings() {
  void router.push({ path: '/settings', query: { tab: 'general' } })
}

function formatPrimary(chaos) {
  return formatCurrencyAmount(chaos, {
    unit: store.preferences.displayUnit,
    chaosPerDivine: store.effectiveChaosPerDivine
  })
}

function formatSecondary(chaos) {
  const alt = store.preferences.displayUnit === 'divine' ? 'chaos' : 'divine'
  return formatCurrencyAmount(chaos, {
    unit: alt,
    chaosPerDivine: store.effectiveChaosPerDivine
  })
}

function formatSignedPrimary(chaos) {
  const prefix = chaos > 0 ? '+' : ''
  return `${prefix}${formatPrimary(chaos)}`
}

function deltaClass(value) {
  if (value > 0) return 'delta-up'
  if (value < 0) return 'delta-down'
  return 'muted'
}

function formatTime(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('zh-CN', { hour12: false })
}

function onUnitChange(unit) {
  void store.updatePreference({ displayUnit: unit })
}

function onToggleExcludeEstimated(val) {
  void store.updatePreference({ excludeEstimated: Boolean(val) })
}

async function onLoadTabs() {
  try {
    await store.loadTabs()
    tabsExpanded.value = true
    ElMessage.success(`已获取 ${store.tabs.length} 个仓库页`)
  } catch (caught) {
    ElMessage.error(caught?.message || '拉取仓库页列表失败')
  }
}

async function onRefreshPrices() {
  try {
    const data = await store.refreshPrices()
    ElMessage.success(data?.priceStatus?.fromCache ? '行情缓存仍在有效期内（30 秒冷却），已沿用最新行情' : `已刷新${store.priceSourceLabel}最新行情`)
  } catch (caught) {
    ElMessage.error(caught?.message || '刷新行情失败')
  }
}

async function onStartScan() {
  try {
    await store.scan()
    tabsExpanded.value = false
    ElMessage.success('仓库盘点完成')
  } catch (caught) {
    if (caught?.code === 'SCAN_CANCELLED') {
      ElMessage.info('已取消本次仓库扫描')
      return
    }
    ElMessage.error(caught?.message || '仓库盘点失败')
  }
}
</script>

<style scoped lang="less">
.estimate-choice { display: flex; align-items: center; gap: 6px; }
.status-bar__actions .el-button { margin-left: 0; }

.rate-badge {
  font-weight: 600;
}

.status-bar-card,
.tab-selector-card {
  margin-bottom: 12px;
  :deep(.el-card__header), :deep(.el-card__body) { padding: 12px 14px; }
}

.tab-selector-card.is-collapsed {
  :deep(.el-card__header) {
    border-bottom: none;
  }
  :deep(.el-card__body) {
    display: none;
  }
}

.status-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.status-bar__info,
.status-bar__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.status-bar__source {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.source-info-icon {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  cursor: help;
}

.scan-progress {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scan-progress__text {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.rate-wait-pill {
  color: var(--el-color-warning);
  font-weight: 600;
}

.warning-strip {
  margin-top: 12px;
}

.tab-selector-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.selector-toggle { color: var(--el-color-primary); font-size: 12px; }
.tab-selector-header__left {
  background: transparent;
  color: inherit;
  padding: 0;
  border: 0;
  font: inherit;
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
}

.tab-selector-header__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.tab-selector-header__actions .el-button { margin-left: 0; }

.tab-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.tab-pill {
  border: 1px solid var(--border-base);
  border-radius: 6px;
  padding: 5px 10px;
  background: var(--surface-2, transparent);
  transition: border-color 0.15s ease, background-color 0.15s ease;
  &.is-selected {
    border-color: var(--brand-color);
    background: color-mix(in srgb, var(--brand-color) 10%, transparent);
  }
  &.is-disabled {
    opacity: 0.55;
  }
}

.tab-pill__inner {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.tab-color-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex: 0 0 9px;
}

.tab-pill__name {
  font-size: 13px;
  color: var(--text-primary);
}

.tab-hint {
  margin: 12px 0 0;
  font-size: 12px;
}

.empty-tabs-hint {
  font-size: 13px;
  padding: 6px 0;
}

.kpi-grid {
  margin-bottom: 16px;
}

.pending-base-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 14px;
  margin-bottom: 14px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--el-color-warning, #e6a23c) 45%, var(--border-base));
  background: color-mix(in srgb, var(--el-color-warning, #e6a23c) 10%, var(--surface-1, transparent));
}

.pending-base-banner__text {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-primary);
}

.kpi-card {
  height: 100%;
  :deep(.el-card__body) {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  &--primary {
    border-color: color-mix(in srgb, var(--brand-color) 50%, var(--border-base));
  }
  &--clickable {
    cursor: pointer;
    transition: border-color 0.15s ease;
    &:hover {
      border-color: var(--brand-color);
    }
  }
}

.kpi-card__label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  color: var(--text-secondary);
}

.kpi-card__value {
  font-size: 24px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.2;
  &.is-muted-value {
    color: var(--text-secondary);
    text-decoration: line-through;
  }
}

.kpi-card__sub {
  font-size: 12px;
}

.view-switcher-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.view-switcher-meta {
  display: flex;
  gap: 6px;
  font-size: 12px;
}

.estimate-choice {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.delta-up {
  color: #22c55e;
}

.delta-down {
  color: #ef4444;
}

.muted {
  color: var(--text-secondary);
}

.mono-num {
  font-variant-numeric: tabular-nums;
}
</style>
