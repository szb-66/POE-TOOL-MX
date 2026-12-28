<template>
  <el-drawer
    :model-value="modelValue"
    title="刷图设置"
    size="min(520px, 94vw)"
    @update:model-value="$emit('update:modelValue', $event)"
    @open="load"
  >
    <div class="settings">
      <!-- 1. 游戏日志 -->
      <section class="setting-block">
        <header>
          <h3>游戏日志</h3>
          <el-tag :type="logTagType" size="small" effect="plain">{{ logState }}</el-tag>
        </header>
        <p class="path mono-num">{{ store.clientStatus.logPath || '尚未定位 Client.txt' }}</p>
        <el-alert
          v-if="store.clientStatus.error"
          :title="store.clientStatus.error"
          type="error"
          :closable="false"
        />
        <div class="actions">
          <el-button size="small" :loading="logBusy" @click="prepareLog">自动检测</el-button>
          <el-button size="small" :disabled="logBusy" @click="selectLog">选择日志文件</el-button>
        </div>
        <p v-if="logGuideHint" class="log-guide-hint">{{ logGuideHint }}</p>
      </section>

      <!-- 2. 入库收益采集与单图成本 -->
      <section class="setting-block">
        <header>
          <h3>入库归属与单图成本</h3>
        </header>
        <el-switch
          :model-value="Boolean(store.snapshot.settings?.enhancements?.loot)"
          :disabled="store.busy"
          active-text="自动入库收益统计"
          @change="onToggleLootTracking"
        />
        <p>
          默认关闭。开启后，刷图中途回城或打完图 15 分钟内一键自动入库会逐格读取物品信息并归属对应地图，入库速度会变慢。
        </p>

        <div class="form-row">
          <label>单图默认成本（C）</label>
          <div class="row-control">
            <el-input-number
              v-model="defaultCostInput"
              :min="0"
              :max="100000"
              :precision="1"
              :step="5"
              size="small"
              controls-position="right"
            />
            <el-button size="small" :disabled="store.busy" @click="saveDefaultCost">应用</el-button>
          </div>
        </div>
        <p>每新进一张图自动带入此成本（如圣甲虫+地图费用），填写后看板将同步展示毛收益与净收益；设为 0 则只看毛收益。</p>

        <div class="form-row">
          <label>当前轮次起点</label>
          <div class="row-control">
            <span class="mono-num muted">{{ formatDateTime(store.snapshot.summary?.sessionStartedAt) }}</span>
            <el-button size="small" :disabled="store.busy" @click="resetSession">重新开始本轮</el-button>
          </div>
        </div>
      </section>

      <!-- 3. 行情与估价设置 -->
      <section class="setting-block">
        <header>
          <h3>行情与估价</h3>
          <el-tag type="success" size="small" effect="plain">
            {{ store.isInternational ? 'poe.ninja 国际服' : '国服价格库' }}
          </el-tag>
        </header>

        <div class="form-row">
          <label>行情赛季</label>
          <div class="row-control">
            <el-select
              v-model="leagueInput"
              size="small"
              filterable
              allow-create
              default-first-option
              placeholder="选择或输入赛季"
              class="league-select"
              @change="onLeagueChange"
            >
              <el-option
                v-for="item in store.leagues"
                :key="item.id"
                :label="item.name"
                :value="item.id"
              />
            </el-select>
            <el-button
              size="small"
              type="primary"
              plain
              :loading="store.refreshingPrices"
              @click="refreshPrices"
            >
              刷新行情
            </el-button>
          </div>
        </div>
        <p v-if="store.priceStatus.updatedAt" class="mono-num">
          已加载 {{ store.priceStatus.itemCount }} 条行情 · {{ store.priceStatus.chaosPerDivine > 0 ? `自动汇率 1 D ≈ ${Math.round(store.priceStatus.chaosPerDivine)} C` : '当前赛季暂未获取到自动 D:C' }} · 更新于 {{ formatDateTime(store.priceStatus.updatedAt) }}
        </p>
        <p v-else>
          {{ store.isInternational
            ? '选择当前赛季后点击「刷新行情」，无需登录官网账号即可自动拉取 poe.ninja 实时物价与 D:C 汇率（与仓库资产共用缓存）。'
            : '点击「刷新行情」即可自动拉取国服价格库快照与当前挑战赛季 D:C 汇率（与仓库资产共用缓存）。' }}
        </p>

        <div class="form-row">
          <label>默认显示单位</label>
          <el-radio-group
            :model-value="store.displayUnit"
            size="small"
            @change="value => act(() => store.setDisplayUnit(value))"
          >
            <el-radio-button value="divine">按神圣石 (D)</el-radio-button>
            <el-radio-button value="chaos">按混沌石 (C)</el-radio-button>
          </el-radio-group>
        </div>

        <div class="form-row">
          <label>忽略低价粉尘（低于 C）</label>
          <div class="row-control">
            <el-input-number
              v-model="minUnitChaosInput"
              :min="0"
              :max="10000"
              :precision="1"
              :step="1"
              size="small"
              controls-position="right"
            />
            <el-button size="small" :disabled="store.busy" @click="saveMinUnitChaos">应用</el-button>
          </div>
        </div>

        <div v-if="overrideCount > 0 || excludedCount > 0" class="override-summary">
          <span>已自定义单价 {{ overrideCount }} 项 · 已排除计价 {{ excludedCount }} 项</span>
          <el-button link type="danger" size="small" @click="clearCustomValuation">清空自定义规则</el-button>
        </div>
      </section>

      <!-- 4. 游戏内浮窗 -->
      <section class="setting-block">
        <header>
          <h3>游戏内浮窗</h3>
        </header>
        <el-switch
          :model-value="store.snapshot.settings?.overlay?.enabled === true"
          :disabled="store.busy"
          active-text="启用极简游戏内浮窗"
          @change="value => act(() => store.commitSettings({ overlay: { enabled: value } }))"
        />
        <p>仅控制游戏前台是否显示极简双行浮窗（计时 + 地图名/传送门），关闭浮窗不影响后台地图追踪计时与掉落记录。内容鼠标穿透，拖动顶部抓手调整位置。</p>
        <div>
          <el-button size="small" @click="act(() => electronApi.mapTracker.controlOverlay('reset'))">
            恢复默认位置
          </el-button>
        </div>
      </section>

      <el-alert
        v-if="store.error || store.snapshot.errors?.length"
        :title="store.error || store.snapshot.errors.join('；')"
        type="error"
        :closable="false"
      />
    </div>
  </el-drawer>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { electronApi } from '@/api/electron.js'
import { useMapTrackerStore } from '@/stores/mapTracker.js'
import { toggleMapTrackerLootTracking } from './lootTrackingToggle.js'
import { formatDateTime } from './formatters.js'

defineProps({ modelValue: Boolean })
defineEmits(['update:modelValue'])

const store = useMapTrackerStore()
const logBusy = ref(false)
const leagueInput = ref('')
const defaultCostInput = ref(0)
const minUnitChaosInput = ref(0)

const logState = computed(() => ({
  started: '监听中',
  resyncing: '重同步中',
  waiting: '等待文件',
  error: '读取失败',
  stopped: '未开启'
}[store.clientStatus.state] || '等待日志'))

const logTagType = computed(() => ({
  started: 'success',
  resyncing: 'warning',
  error: 'danger'
}[store.clientStatus.state] || 'info'))

const logGuideHint = computed(() => {
  if (store.clientStatus.state === 'started' || store.clientStatus.state === 'resyncing') return ''
  if (store.clientStatus.logPath && store.clientStatus.state === 'waiting') {
    return '当前路径暂不可访问，已保留原路径；启动游戏或文件恢复后会自动继续监听，也可手动重选。'
  }
  if (!store.clientStatus.logPath) {
    return '自动检测需先启动游戏（启动后也会自动继续定位）；也可点击「选择日志文件」手动选中游戏目录 logs 文件夹下的 Client.txt。'
  }
  return ''
})

const overrideCount = computed(() => Object.keys(store.valuation.overrides || {}).length)
const excludedCount = computed(() => (store.valuation.excludedKeys || []).length)

function syncLocalInputs() {
  leagueInput.value = store.valuation.league || ''
  defaultCostInput.value = Number(store.valuation.defaultMapCostChaos) || 0
  minUnitChaosInput.value = Number(store.valuation.minUnitChaos) || 0
}

watch(() => store.valuation, syncLocalInputs, { immediate: true, deep: true })

async function act(operation, successText = '') {
  try {
    const result = await operation()
    if (result?.success === false) throw new Error(result.error?.message || '操作失败')
    if (successText) ElMessage.success(successText)
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function onToggleLootTracking(value) {
  await act(() => toggleMapTrackerLootTracking(store, value))
}

async function load() {
  await act(() => Promise.all([
    store.refresh(),
    store.refreshClient(),
    store.loadLeagues()
  ]))
  syncLocalInputs()
}

async function retryTrackerInitIfNeeded() {
  if (store.snapshot.initializationState !== 'failed') return
  const ready = store.clientStatus.enabled
    && store.clientStatus.logPath
    && ['started', 'resyncing'].includes(store.clientStatus.state)
  if (!ready) return
  await store.refresh({ waitForReady: true })
}

async function prepareLog() {
  logBusy.value = true
  try {
    await act(async () => {
      const hasDetect = typeof electronApi.clientEvents.detectLogPath === 'function'
      const result = hasDetect
        ? await electronApi.clientEvents.detectLogPath({ enable: true })
        : await electronApi.clientEvents.updateSettings({ enabled: true })
      if (result?.success === false) throw new Error(result.error?.message || '自动检测日志失败')
      await store.refreshClient()
      await retryTrackerInitIfNeeded()

      if (hasDetect && result?.data && typeof result.data.detected === 'boolean') {
        if (result.data.detected) {
          ElMessage.success(result.data.changed ? '已自动定位 Client.txt 并开始监听' : '已确认当前 Client.txt 监听正常')
        } else if (result.data.preservedPrevious) {
          ElMessage.warning('未检测到运行中的游戏客户端，已保留原有日志路径；请先启动游戏或手动选择日志文件')
        } else {
          ElMessage.warning('未检测到运行中的游戏客户端，启动游戏后将自动继续定位，或手动选择 Client.txt')
        }
        return
      }

      const ready = store.clientStatus.enabled
        && store.clientStatus.logPath
        && ['started', 'resyncing'].includes(store.clientStatus.state)
      if (ready) ElMessage.success('已确认当前 Client.txt 监听正常')
      else ElMessage.warning('未检测到运行中的游戏客户端，请先启动游戏或手动选择 Client.txt')
    })
  } finally {
    logBusy.value = false
  }
}

async function selectLog() {
  logBusy.value = true
  try {
    await act(async () => {
      const result = await electronApi.clientEvents.selectLogFile()
      if (result?.success === false) throw new Error(result.error?.message)
      await store.refreshClient()
      await retryTrackerInitIfNeeded()
    })
  } finally {
    logBusy.value = false
  }
}

async function onLeagueChange(league) {
  await act(() => store.updateValuation({ league: String(league || '').trim() }))
}

async function refreshPrices() {
  const league = String(leagueInput.value || '').trim()
  if (store.isInternational && !league) {
    ElMessage.warning('请先选择或输入国际服赛季名称')
    return
  }
  await act(
    () => store.refreshPrices({ league, force: true }),
    store.isInternational ? '已更新 poe.ninja 行情' : '已更新国服价格库行情'
  )
}

async function saveDefaultCost() {
  await act(
    () => store.updateValuation({ defaultMapCostChaos: Number(defaultCostInput.value) || 0 }),
    '已保存单图默认成本'
  )
}

async function saveMinUnitChaos() {
  await act(
    () => store.updateValuation({ minUnitChaos: Number(minUnitChaosInput.value) || 0 }),
    '已更新低价过滤阈值'
  )
}

async function resetSession() {
  await act(() => store.startNewSession(), '已重新开始本轮统计')
}

async function clearCustomValuation() {
  try {
    await ElMessageBox.confirm('确定清空全部自定义单价和排除物品列表？', '清空自定义规则', { type: 'warning' })
    await store.updateValuation({ overrides: {}, excludedKeys: [] })
    ElMessage.success('已恢复全部默认计价规则')
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error?.message || '操作失败')
  }
}
</script>

<style scoped lang="less">
.settings {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  min-width: 0;
}

.setting-block {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  min-width: 0;
  padding-top: 14px;
  border-top: 1px solid var(--border-base);

  &:first-child {
    border-top: 0;
    padding-top: 0;
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  h3 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
  }

  p {
    margin: 0;
    color: var(--text-secondary);
    font-size: 12px;
    line-height: 1.6;
  }
}

.path {
  overflow-wrap: anywhere;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--surface-2, var(--el-fill-color-lighter));
}

.actions {
  display: flex;
  gap: 8px;
}

.form-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;

  label {
    font-size: 13px;
    color: var(--text-primary);
  }
}

.row-control {
  display: flex;
  align-items: center;
  gap: 8px;
}

.league-select {
  width: 170px;
}

.override-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-secondary);
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--surface-2, var(--el-fill-color-lighter));
}

.mono-num {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
}

.muted {
  color: var(--text-secondary);
  font-size: 12px;
}
</style>
