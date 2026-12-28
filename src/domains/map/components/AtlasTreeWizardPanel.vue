<template>
  <aside class="atlas-wizard">
    <!-- 顶部方案与快捷工具区 -->
    <section class="wizard-section wizard-section--toolbar">
      <div class="plan-row">
        <el-select
          :model-value="store.activePlanId"
          size="small"
          class="plan-select"
          :placeholder="isEn ? 'Select plan' : '选择已保存方案'"
          @update:model-value="handleSelectPlan"
        >
          <el-option
            v-for="plan in store.plans"
            :key="plan.id"
            :label="plan.name"
            :value="plan.id"
          >
            <div class="plan-option">
              <span class="plan-option__name">{{ plan.name }}</span>
              <span class="plan-option__meta">{{ plan.allocatedNodeIds?.length || 0 }}/{{ plan.budget }}</span>
            </div>
          </el-option>
        </el-select>

        <el-dropdown trigger="click" @command="handlePlanCommand">
          <el-button size="small" :title="isEn ? 'Plan actions' : '方案管理'">
            <el-icon><MoreFilled /></el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="save">{{ isEn ? 'Save current' : '保存当前方案' }}</el-dropdown-item>
              <el-dropdown-item command="create">{{ isEn ? 'New plan...' : '另存为新方案...' }}</el-dropdown-item>
              <el-dropdown-item command="rename">{{ isEn ? 'Rename...' : '重命名当前方案...' }}</el-dropdown-item>
              <el-dropdown-item
                command="delete"
                divided
                :disabled="store.plans.length <= 1"
              >
                {{ isEn ? 'Delete plan' : '删除当前方案' }}
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>

      <!-- 主功能入口：游戏内悬浮参考窗（独立暖金主操作 CTA，首屏一眼可见） -->
      <div class="overlay-cta-block" :class="{ 'is-open': store.overlayOpen }">
        <el-button
          type="primary"
          class="overlay-primary-cta"
          @click="handleToggleOverlay"
        >
          <el-icon class="overlay-primary-cta__icon"><Monitor /></el-icon>
          <span class="overlay-primary-cta__label">
            {{ store.overlayOpen
              ? (isEn ? 'Close In-Game Reference Overlay' : '关闭游戏内参考窗')
              : (isEn ? 'Open In-Game Reference Overlay' : '打开游戏内参考窗') }}
          </span>
          <span class="overlay-primary-cta__badge">
            {{ store.overlayOpen
              ? (store.overlayClickThrough ? (isEn ? 'Pass-Through' : '穿透中') : (isEn ? 'Pinned' : '已置顶'))
              : (isEn ? 'Always on Top' : '游戏内对照') }}
          </span>
        </el-button>

        <!-- 浮窗已开启时的就近状态提示与防锁死解除穿透入口 -->
        <div v-if="store.overlayOpen" class="overlay-quick-bar">
          <span class="overlay-quick-bar__status">
            {{ store.overlayClickThrough
              ? (isEn ? 'Click-through locked' : '已开启点击穿透 · 移至浮窗顶栏也可操作')
              : (isEn ? 'Pinned above game window' : '已置顶显示 · 悬停大点可查看已选变体') }}
          </span>
          <div v-if="store.overlayClickThrough" class="overlay-quick-bar__btns">
            <el-button
              size="small"
              type="warning"
              plain
              @click="store.setOverlayClickThrough(false)"
            >
              {{ isEn ? 'Unlock' : '解除穿透' }}
            </el-button>
          </div>
        </div>
      </div>

      <div class="toolbar-actions">
        <el-button size="small" @click="openImportDialog">
          {{ isEn ? 'Import URL' : '导入链接' }}
        </el-button>
        <el-button size="small" @click="handleCopyUrl">
          {{ isEn ? 'Copy URL' : '复制链接' }}
        </el-button>
        <el-button
          size="small"
          class="lang-btn"
          :title="isEn ? 'Switch language' : '切换简中 / EN'"
          @click="toggleLang"
        >
          {{ isEn ? 'EN' : '简中' }}
        </el-button>
      </div>
    </section>

    <!-- ① 点数预算 -->
    <section class="wizard-section">
      <div class="section-head">
        <span class="section-title">{{ isEn ? '1. Point Budget' : '① 点数预算' }}</span>
        <span class="section-value">{{ store.budget }} {{ isEn ? 'pts' : '点' }}</span>
      </div>
      <div class="budget-presets">
        <button
          v-for="preset in BUDGET_PRESETS"
          :key="preset.id"
          type="button"
          class="chip-btn chip-btn--budget"
          :class="{ 'is-active': store.budget === preset.points }"
          :title="preset.description"
          @click="store.setBudget(preset.points)"
        >
          <span>{{ shortBudgetLabel(preset) }}</span>
          <strong>{{ preset.points }}</strong>
        </button>
      </div>
      <div class="budget-slider-row">
        <el-slider
          :model-value="store.budget"
          :min="20"
          :max="150"
          :step="1"
          :show-tooltip="false"
          @update:model-value="store.setBudget"
        />
      </div>
    </section>

    <!-- ② 主玩法策略（全量 23 套 3.30 真实高频主玩法） -->
    <section class="wizard-section">
      <div class="section-head">
        <span class="section-title">
          {{ isEn ? '2. Main Strategy' : '② 主玩法策略' }}
          <el-tooltip
            :content="isEn ? 'Pick a 3.30 farming core for instant Steiner routing, or click nodes on the canvas to fine-tune freely.' : '点选任意 3.30 真实高频主玩法即毫秒生成最优连通路径；在右侧画布点选节点将自动进入自由微调态。'"
            placement="top"
          >
            <el-icon class="help-icon"><QuestionFilled /></el-icon>
          </el-tooltip>
        </span>
        <span v-if="store.mode === 'manual'" class="manual-mode-pill">
          <span>{{ isEn ? 'Manual' : '自由微调' }}</span>
          <button type="button" class="inline-link-btn" @click="store.reapplyGuidedStrategy()">
            {{ isEn ? 'Re-solve' : '重算' }}
          </button>
        </span>
        <span v-else-if="store.solveMs > 0" class="solve-ms">{{ store.solveMs }}ms</span>
      </div>

      <div class="strategy-grid">
        <button
          v-for="item in store.mainStrategies"
          :key="item.id"
          type="button"
          class="chip-btn chip-btn--strategy"
          :class="{ 'is-active': store.mainStrategyId === item.id && store.mode === 'guided' }"
          :title="`${item.name}：${item.summary}`"
          @click="store.selectMainStrategy(item.id)"
        >
          {{ isEn ? item.nameEn : item.name }}
        </button>
      </div>
    </section>

    <!-- ③ 副玩法与通用增益（全量 22 套模块，按类别分组 + 互斥自动消解轻提示） -->
    <section class="wizard-section">
      <div class="section-head">
        <span class="section-title">
          {{ isEn ? '3. Secondary & Utility' : '③ 副玩法与通用增益' }}
          <el-tooltip
            :content="isEn ? 'Multi-select support modules. Conflicting Eldritch / Maven / Unwavering Vision options are resolved automatically.' : '支持多选叠加；红王/蓝王/贤主与坚决凝望/丝线等互斥项将自动消解并提示。'"
            placement="top"
          >
            <el-icon class="help-icon"><QuestionFilled /></el-icon>
          </el-tooltip>
        </span>
        <span class="section-meta">{{ store.secondaryModuleIds.length }}/{{ store.secondaryModules.length }}</span>
      </div>

      <div v-for="group in secondaryGroups" :key="group.key" class="secondary-group">
        <div class="secondary-group__label">{{ isEn ? group.labelEn : group.label }}</div>
        <div class="secondary-grid">
          <button
            v-for="mod in group.items"
            :key="mod.id"
            type="button"
            class="chip-btn chip-btn--secondary"
            :class="{ 'is-active': store.secondaryModuleIds.includes(mod.id) }"
            :title="mod.summary"
            @click="store.toggleSecondaryModule(mod.id)"
          >
            {{ isEn ? mod.nameEn : mod.name }}
          </button>
        </div>
      </div>

      <div v-if="store.conflictNotes.length" class="conflict-strip">
        <div v-for="(note, idx) in store.conflictNotes" :key="idx" class="conflict-strip__item">
          {{ note }}
        </div>
      </div>
    </section>

    <!-- 刷图配套（紧凑 3 行纯只读卡片，有额外耗材时多 1 行） -->
    <section class="wizard-section wizard-section--map-setup">
      <div class="section-head">
        <span class="section-title">{{ isEn ? 'Map Setup' : '刷图配套' }}</span>
        <span v-if="store.mapSetup.totalPriceText" class="map-setup-total">
          {{ store.mapSetup.totalPriceText }}
        </span>
      </div>

      <div class="map-setup-rows">
        <!-- 第 1 行：丝线（含倍增词缀最便宜自动优选与坚决凝望单丝线收束） -->
        <div class="map-setup-row">
          <span class="map-setup-row__label">{{ isEn ? 'Threads' : '丝线' }}</span>
          <div class="map-setup-row__content">
            <span v-if="store.mapSetup.unwaveringBadge" class="map-setup-badge map-setup-badge--warn">
              {{ store.mapSetup.unwaveringBadge }}
            </span>
            <template v-if="store.mapSetup.threads.length">
              <span
                v-for="item in store.mapSetup.threads"
                :key="item.id"
                class="map-setup-pill"
                :class="{ 'is-auto': item.autoPicked }"
                :title="item.tooltip"
              >
                <span class="map-setup-pill__name">{{ item.shortLabel }} ×{{ item.count }}</span>
                <span v-if="item.priceText" class="map-setup-pill__price">{{ item.priceText }}</span>
              </span>
            </template>
            <span v-else class="map-setup-empty">
              {{ store.mapSetup.emptyThreadsText }}
            </span>
          </div>
        </div>

        <!-- 第 2 行：势力（动态跟随盘面红王 / 蓝王 / 贤主） -->
        <div class="map-setup-row">
          <span class="map-setup-row__label">{{ isEn ? 'Influence' : '势力' }}</span>
          <div class="map-setup-row__content">
            <span
              class="map-setup-text"
              :class="{ 'is-conflict': store.mapSetup.influenceId === 'conflict' }"
            >
              {{ store.mapSetup.influenceLabel }}
            </span>
          </div>
        </div>

        <!-- 第 3 行：地图要点（1 句核心要点） -->
        <div class="map-setup-row">
          <span class="map-setup-row__label">{{ isEn ? 'Map' : '地图' }}</span>
          <div class="map-setup-row__content">
            <span class="map-setup-text map-setup-text--hint">{{ store.mapSetup.mapHint }}</span>
          </div>
        </div>

        <!-- 选配第 4 行：耗材（仅策略需要余烬/贤主钉等耗材时渲染） -->
        <div v-if="store.mapSetup.extras.length" class="map-setup-row">
          <span class="map-setup-row__label">{{ isEn ? 'Extras' : '耗材' }}</span>
          <div class="map-setup-row__content">
            <span
              v-for="extra in store.mapSetup.extras"
              :key="extra.id"
              class="map-setup-pill map-setup-pill--extra"
              :title="extra.name"
            >
              <span class="map-setup-pill__name">
                {{ extra.shortLabel }}<template v-if="extra.count > 1"> ×{{ extra.count }}</template>
              </span>
              <span v-if="extra.priceText" class="map-setup-pill__price">{{ extra.priceText }}</span>
            </span>
          </div>
        </div>
      </div>
    </section>

    <!-- ④ 实时实话指标 & BD 避坑区 -->
    <section class="wizard-section">
      <div class="section-head">
        <span class="section-title">{{ isEn ? '4. Real Metrics & Summary' : '④ 实时指标与汇总' }}</span>
        <span v-if="store.usedWormholePairs.length > 0" class="wormhole-pill">
          {{ isEn ? `Wormhole ×${store.usedWormholePairs.length}` : `已用跳跃点 ×${store.usedWormholePairs.length}` }}
        </span>
      </div>

      <div class="metrics-grid">
        <div class="metric-cell">
          <span class="metric-cell__label">{{ isEn ? 'Used / Budget' : '已用 / 预算' }}</span>
          <strong class="metric-cell__value" :class="{ 'is-over': store.usedPoints > store.budget }">
            {{ store.usedPoints }}/{{ store.budget }}
          </strong>
        </div>
        <div class="metric-cell">
          <span class="metric-cell__label">{{ isEn ? 'Core / Major' : '核心 / 大点' }}</span>
          <strong class="metric-cell__value">{{ store.corePoints }} / {{ store.majorPoints }}</strong>
        </div>
        <div class="metric-cell">
          <span class="metric-cell__label">{{ isEn ? 'Travel' : '过路点' }}</span>
          <strong class="metric-cell__value">
            {{ store.travelPoints }} <em>({{ Math.round(store.travelRatio * 100) }}%)</em>
          </strong>
        </div>
      </div>

      <!-- 核心属性汇总 -->
      <div v-if="store.statsSummary.length" class="stats-box">
        <div class="stats-list">
          <div v-for="stat in visibleStats" :key="stat.key" class="stat-row">
            <span class="stat-row__label">{{ stat.label }}</span>
            <strong class="stat-row__val">{{ stat.formatted }}</strong>
          </div>
        </div>
        <button
          v-if="store.statsSummary.length > 6"
          type="button"
          class="expand-stats-btn"
          @click="statsExpanded = !statsExpanded"
        >
          {{ statsExpanded
            ? (isEn ? 'Collapse stats' : '收起属性汇总')
            : (isEn ? `Show all (${store.statsSummary.length})` : `展开全部 ${store.statsSummary.length} 项属性`) }}
        </button>
      </div>
      <div v-else class="empty-stats-hint">
        {{ isEn ? 'No allocated nodes yet.' : '当前盘面尚未点亮节点。' }}
      </div>

      <!-- BD 避坑提醒（仅命中风险时渲染，无风险时不占空间） -->
      <div v-if="store.riskWarnings.length" class="risk-box">
        <div class="risk-box__title">
          {{ isEn ? 'Build Risk Alerts' : 'BD 避坑提醒' }} ({{ store.riskWarnings.length }})
        </div>
        <button
          v-for="warn in store.riskWarnings"
          :key="warn.id"
          type="button"
          class="risk-item"
          :class="`is-${warn.severity}`"
          @click="handleFocusRisk(warn)"
        >
          <div class="risk-item__head">
            <span class="risk-item__badge">
              {{ warn.severity === 'high' ? (isEn ? 'High' : '高危') : warn.severity === 'medium' ? (isEn ? 'Warn' : '注意') : (isEn ? 'Note' : '提示') }}
            </span>
            <strong class="risk-item__title">{{ warn.title }}</strong>
          </div>
          <p class="risk-item__detail">{{ warn.detail }}</p>
        </button>
      </div>
    </section>

    <!-- 导入官方链接弹窗 -->
    <el-dialog
      v-model="importDialogVisible"
      :title="isEn ? 'Import Official Atlas Tree URL' : '导入官方异界天赋链接'"
      width="460px"
      append-to-body
    >
      <el-input
        v-model="importUrlText"
        type="textarea"
        :rows="3"
        :placeholder="isEn ? 'Paste poe.game.qq.com / pathofexile.com atlas tree URL or hash...' : '粘贴国服 / 国际服官方异界天赋链接或纯编码 hash...'"
      />
      <p v-if="importError" class="dialog-error">{{ importError }}</p>
      <template #footer>
        <el-button @click="importDialogVisible = false">{{ isEn ? 'Cancel' : '取消' }}</el-button>
        <el-button type="primary" @click="confirmImportUrl">{{ isEn ? 'Import' : '确认导入' }}</el-button>
      </template>
    </el-dialog>

    <!-- 新建 / 重命名方案弹窗 -->
    <el-dialog
      v-model="planNameDialogVisible"
      :title="planNameMode === 'create' ? (isEn ? 'New Plan' : '另存为新方案') : (isEn ? 'Rename Plan' : '重命名方案')"
      width="380px"
      append-to-body
    >
      <el-input
        v-model="planNameInput"
        maxlength="32"
        show-word-limit
        :placeholder="isEn ? 'Enter plan name' : '输入方案名称'"
        @keyup.enter="confirmPlanName"
      />
      <template #footer>
        <el-button @click="planNameDialogVisible = false">{{ isEn ? 'Cancel' : '取消' }}</el-button>
        <el-button type="primary" @click="confirmPlanName">{{ isEn ? 'Confirm' : '确认' }}</el-button>
      </template>
    </el-dialog>
  </aside>
</template>

<script setup>
import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Monitor, MoreFilled, QuestionFilled } from '@element-plus/icons-vue'
import { BUDGET_PRESETS } from '@/utils/atlasTree/semantics.js'
import { useAtlasTreeStore } from '@/stores/atlasTree.js'
import { electronApi } from '@/api/electron.js'

const emit = defineEmits(['focus-node'])

const store = useAtlasTreeStore()
const statsExpanded = ref(false)

const importDialogVisible = ref(false)
const importUrlText = ref('')
const importError = ref('')

const planNameDialogVisible = ref(false)
const planNameMode = ref('create')
const planNameInput = ref('')

const isEn = computed(() => store.lang === 'en')

const secondaryGroups = computed(() => [
  {
    key: 'utility',
    label: '通用与掉图',
    labelEn: 'Utility & Sustain',
    items: store.secondaryModules.filter((m) => m.group === 'utility')
  },
  {
    key: 'influence',
    label: '地图势力（互斥）',
    labelEn: 'Influence (Exclusive)',
    items: store.secondaryModules.filter((m) => m.group === 'influence')
  },
  {
    key: 'special',
    label: '特色玩法与补充机制',
    labelEn: 'Special Encounters',
    items: store.secondaryModules.filter((m) => m.group === 'special')
  },
  {
    key: 'mechanic',
    label: '顺手机制',
    labelEn: 'Quick-Splash Mechanics',
    items: store.secondaryModules.filter((m) => m.group === 'mechanic')
  }
])

const visibleStats = computed(() => (
  statsExpanded.value ? store.statsSummary : store.statsSummary.slice(0, 6)
))

function shortBudgetLabel(preset) {
  const map = {
    league_start: isEn.value ? 'Start' : '开荒',
    early_red: isEn.value ? 'Red' : '红图',
    endgame_core: isEn.value ? 'Core' : '成型',
    full_endgame: isEn.value ? 'Full' : '满点'
  }
  return map[preset.id] || preset.label
}

function handleSelectPlan(planId) {
  store.selectPlan(planId)
}

async function handlePlanCommand(command) {
  if (command === 'save') {
    store.saveCurrentPlan()
    ElMessage.success(isEn.value ? 'Plan saved' : '已保存当前异界天赋方案')
    return
  }
  if (command === 'create') {
    planNameMode.value = 'create'
    planNameInput.value = store.activeStrategy
      ? `${isEn.value ? store.activeStrategy.nameEn : store.activeStrategy.name} (${store.budget})`
      : ''
    planNameDialogVisible.value = true
    return
  }
  if (command === 'rename') {
    planNameMode.value = 'rename'
    planNameInput.value = store.activePlan?.name || ''
    planNameDialogVisible.value = true
    return
  }
  if (command === 'delete' && store.plans.length > 1) {
    try {
      await ElMessageBox.confirm(
        isEn.value
          ? `Delete plan "${store.activePlan?.name || ''}"?`
          : `确定删除方案「${store.activePlan?.name || ''}」吗？`,
        isEn.value ? 'Delete Plan' : '删除方案',
        { type: 'warning', confirmButtonText: isEn.value ? 'Delete' : '删除', cancelButtonText: isEn.value ? 'Cancel' : '取消' }
      )
      store.deletePlan(store.activePlanId)
      ElMessage.success(isEn.value ? 'Plan deleted' : '方案已删除')
    } catch {
      // 用户取消
    }
  }
}

function confirmPlanName() {
  const name = planNameInput.value.trim()
  if (!name) {
    ElMessage.warning(isEn.value ? 'Please enter a plan name' : '请输入方案名称')
    return
  }
  if (planNameMode.value === 'create') {
    store.createPlan(name)
    ElMessage.success(isEn.value ? 'Plan created' : '已新建并保存方案')
  } else {
    store.renamePlan(store.activePlanId, name)
    ElMessage.success(isEn.value ? 'Plan renamed' : '方案已重命名')
  }
  planNameDialogVisible.value = false
}

function openImportDialog() {
  importUrlText.value = ''
  importError.value = ''
  importDialogVisible.value = true
}

function confirmImportUrl() {
  const res = store.importOfficialUrl(importUrlText.value)
  if (!res.ok) {
    importError.value = res.error || (isEn.value ? 'Invalid official URL' : '链接解析失败')
    return
  }
  importDialogVisible.value = false
  if (res.warnings?.length) {
    ElMessage.warning(res.warnings[0])
  } else {
    ElMessage.success(isEn.value ? `Imported ${store.usedPoints} nodes` : `已导入 ${store.usedPoints} 个 3.30 异界节点`)
  }
}

async function handleCopyUrl() {
  const url = store.encodedLink?.url
  if (!url) return
  try {
    await electronApi.clipboard.writeText(url)
    ElMessage.success(isEn.value ? 'Official Atlas URL copied' : '已复制官方异界天赋链接')
  } catch {
    ElMessage.error(isEn.value ? 'Failed to copy URL' : '复制链接失败')
  }
}

function toggleLang() {
  store.setLang(store.lang === 'zh' ? 'en' : 'zh')
}

async function handleToggleOverlay() {
  await store.toggleOverlay()
}

function handleFocusRisk(warn) {
  const targetId = warn?.triggerNodeIds?.[0]
  if (targetId) emit('focus-node', targetId)
}
</script>

<style scoped lang="less">
.atlas-wizard {
  width: 364px;
  flex: 0 0 364px;
  height: 100%;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 12px 24px;
  border-right: 1px solid var(--border-base);
  background: var(--surface-1);
}

.wizard-section {
  padding: 10px 12px;
  border-radius: var(--border-radius-md);
  border: 1px solid var(--border-lighter);
  background: var(--surface-2);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.wizard-section--toolbar {
  gap: 8px;
}

.plan-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.plan-select {
  flex: 1 1 auto;
  min-width: 0;
}

.plan-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.plan-option__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plan-option__meta {
  font-family: var(--font-numeric);
  font-size: 11px;
  color: var(--text-secondary);
}

.overlay-cta-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.overlay-primary-cta {
  width: 100%;
  height: 36px;
  padding: 0 12px;
  font-weight: 600;
  justify-content: flex-start;

  :deep(> span) {
    width: 100%;
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }
}

.overlay-primary-cta__icon {
  font-size: 16px;
  flex-shrink: 0;
}

.overlay-primary-cta__label {
  font-size: 13px;
  letter-spacing: 0.01em;
}

.overlay-primary-cta__badge {
  margin-left: auto;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: rgba(0, 0, 0, 0.22);
  color: inherit;
  white-space: nowrap;
}

.toolbar-actions {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;

  :deep(.el-button) {
    margin-left: 0;
    padding-left: 8px;
    padding-right: 8px;
  }
}

.overlay-quick-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--border-radius-sm);
  background: var(--el-color-primary-light-9);
  font-size: 12px;
  color: var(--text-primary);
}

.overlay-quick-bar__status {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.overlay-quick-bar__btns {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.section-title {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.help-icon {
  font-size: 13px;
  color: var(--text-secondary);
  cursor: help;
}

.section-value,
.section-meta,
.solve-ms {
  font-family: var(--font-numeric);
  font-size: 12px;
  color: var(--text-secondary);
}

.section-value {
  color: var(--brand-color);
  font-weight: 600;
}

.manual-mode-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 1px 7px;
  border-radius: 4px;
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning);
  font-size: 11px;
}

.inline-link-btn {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--brand-color);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: underline;
}

.budget-presets {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}

.budget-slider-row {
  padding: 0 6px;
}

.chip-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 0;
  padding: 5px 8px;
  border-radius: var(--border-radius-sm);
  border: 1px solid var(--border-base);
  background: var(--surface-1);
  color: var(--text-regular);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.25;
  cursor: pointer;
  transition: border-color 0.14s ease, color 0.14s ease, background-color 0.14s ease;

  &:hover {
    border-color: var(--brand-color);
    color: var(--text-primary);
    background: var(--surface-hover);
  }

  &.is-active {
    border-color: var(--brand-color);
    background: var(--el-color-primary-light-9);
    color: var(--text-primary);
    font-weight: 600;
  }
}

.chip-btn--budget {
  flex-direction: column;
  gap: 1px;
  padding: 5px 4px;

  strong {
    font-family: var(--font-numeric);
    font-size: 12px;
    color: var(--brand-color);
  }
}

.strategy-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px;
}

.chip-btn--strategy {
  justify-content: flex-start;
  padding: 6px 8px;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.secondary-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.secondary-group__label {
  font-size: 11px;
  color: var(--text-secondary);
}

.secondary-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.chip-btn--secondary {
  padding: 4px 8px;
  font-size: 11.5px;
}

.conflict-strip {
  padding: 6px 8px;
  border-radius: var(--border-radius-sm);
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning);
  font-size: 11.5px;
  line-height: 1.45;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.wormhole-pill {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--el-color-info-light-9);
  color: var(--el-color-info);
  font-size: 11px;
  font-weight: 600;
}

.wizard-section--map-setup {
  gap: 6px;
}

.map-setup-total {
  font-family: var(--font-numeric);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--brand-color);
  white-space: nowrap;
}

.map-setup-rows {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.map-setup-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  font-size: 11.5px;
  line-height: 1.4;
}

.map-setup-row__label {
  flex: 0 0 auto;
  min-width: 28px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.map-setup-row__content {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.map-setup-pill {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  max-width: 100%;
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--border-base);
  background: var(--surface-1);
  color: var(--text-primary);
  font-size: 11.5px;
  line-height: 1.35;
  cursor: default;
  user-select: text;

  &.is-auto {
    border-style: dashed;
  }
}

.map-setup-pill--extra {
  border-color: var(--border-base);
}

.map-setup-pill__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.map-setup-pill__price {
  flex-shrink: 0;
  font-family: var(--font-numeric);
  font-size: 11px;
  color: var(--brand-color);
}

.map-setup-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  line-height: 1.35;
  white-space: nowrap;
}

.map-setup-badge--warn {
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning);
  font-weight: 600;
}

.map-setup-text {
  color: var(--text-primary);
  word-break: break-word;

  &.is-conflict {
    color: var(--el-color-warning);
    font-weight: 600;
  }
}

.map-setup-text--hint {
  color: var(--text-regular);
}

.map-setup-empty {
  color: var(--text-secondary);
}

.metrics-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.metric-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border-radius: var(--border-radius-sm);
  background: var(--surface-1);
}

.metric-cell__label {
  font-size: 11px;
  color: var(--text-secondary);
}

.metric-cell__value {
  font-family: var(--font-numeric);
  font-size: 13px;
  color: var(--text-primary);

  em {
    font-style: normal;
    font-size: 11px;
    font-weight: 400;
    color: var(--text-secondary);
  }

  &.is-over {
    color: var(--danger-color);
  }
}

.stats-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.stats-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.stat-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 6px;
  border-radius: 4px;
  background: var(--surface-1);
  font-size: 12px;
}

.stat-row__label {
  min-width: 0;
  color: var(--text-regular);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stat-row__val {
  flex-shrink: 0;
  font-family: var(--font-numeric);
  color: var(--brand-color);
}

.expand-stats-btn {
  align-self: flex-start;
  border: 0;
  padding: 2px 4px;
  background: transparent;
  color: var(--brand-color);
  font-size: 12px;
  cursor: pointer;

  &:hover {
    text-decoration: underline;
  }
}

.empty-stats-hint {
  font-size: 12px;
  color: var(--text-secondary);
  text-align: center;
  padding: 6px 0;
}

.risk-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--border-lighter);
}

.risk-box__title {
  font-size: 12px;
  font-weight: 600;
  color: var(--el-color-warning);
}

.risk-item {
  width: 100%;
  padding: 7px 9px;
  border-radius: var(--border-radius-sm);
  border: 1px solid transparent;
  background: var(--surface-1);
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;

  &.is-high {
    border-color: var(--el-color-danger-light-5);
    background: var(--el-color-danger-light-9);

    .risk-item__badge {
      background: var(--danger-color);
      color: #fff;
    }
  }

  &.is-medium {
    border-color: var(--el-color-warning-light-5);
    background: var(--el-color-warning-light-9);

    .risk-item__badge {
      background: var(--warning-color);
      color: #161108;
    }
  }

  &.is-info {
    border-color: var(--el-color-info-light-5);
    background: var(--el-color-info-light-9);

    .risk-item__badge {
      background: var(--el-color-info);
      color: #fff;
    }
  }

  &:hover {
    filter: brightness(1.06);
  }
}

.risk-item__head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 3px;
}

.risk-item__badge {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: 3px;
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1.5;
}

.risk-item__title {
  font-size: 12px;
  color: var(--text-primary);
}

.risk-item__detail {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.42;
  color: var(--text-regular);
}

.dialog-error {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--danger-color);
}
</style>
