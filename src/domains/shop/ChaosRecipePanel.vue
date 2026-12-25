<template>
  <el-card class="section-card chaos-recipe-card">
    <div class="chaos-panel">
      <div class="chaos-top-bar">
        <div class="chaos-top-main">
          <div class="chaos-enable-row">
            <span class="chaos-enable-label">启用功能</span>
            <el-switch
              :model-value="store.settings.enabled"
              :disabled="readOnly"
              aria-label="游戏内商店配方控制"
              @change="toggleEnabled"
            />
          </div>
          <div class="chaos-account-meta">
            <span class="chaos-meta-label">{{ currentServer.label }}账号</span>
            <el-tag size="small" :type="store.auth.authenticated ? 'success' : 'info'">
              {{ store.auth.authenticated ? store.auth.accountName : '未登录' }}
            </el-tag>
            <el-button size="small" type="primary" plain @click="$router.push(settingsRoute('general'))">
              前往账号设置
            </el-button>
          </div>
        </div>
        <div class="chaos-top-actions">
          <template v-if="['running', 'paused'].includes(store.automation.status)">
            <el-button v-if="store.automation.status === 'running'" @click="store.pauseAutomation">暂停</el-button>
            <el-button
              v-if="store.automation.status === 'paused'"
              type="primary"
              :title="store.automation.tabName"
              @click="store.resumeAutomation"
            >
              <span class="resume-label">{{ store.automation.code === 'INVENTORY_FULL'
                ? '清空背包后继续'
                : `继续取件 · ${store.automation.tabName}` }}</span>
            </el-button>
            <el-button type="danger" @click="store.stopAutomation">紧急停止</el-button>
          </template>
          <el-button
            v-else-if="store.auth.authenticated"
            type="primary"
            :loading="store.busy"
            :disabled="!store.league || !store.settings.selectedTabIds.length"
            @click="store.refresh"
          >
            刷新仓库并计算
          </el-button>
        </div>
      </div>

      <p class="muted chaos-intro">
        开启后，同时打开仓库与背包即可在游戏内共享取件浮窗中操作配方按钮。取件速度沿用「设置 → 自动操作」的全局时序。
      </p>

      <el-alert v-if="readOnly" title="当前服务器暂未开放游戏内配方控制。" type="info" :closable="false" />

      <div v-if="store.error" class="configuration-correction-alert">
        <el-alert
          :title="`${store.error.code}：${store.error.message}`"
          type="error"
          :closable="false"
          show-icon
        />
        <el-button v-if="shopErrorCorrectionIssue" type="warning" plain @click="openShopCorrection(store.error)">
          重新配置
        </el-button>
      </div>

      <div v-if="store.automation.event === 'error'" class="configuration-correction-alert">
        <el-alert
          :title="`自动取件已停止：${store.automation.reason || '未知错误'}`"
          type="error"
          :closable="false"
          show-icon
        />
        <el-button v-if="shopAutomationCorrectionIssue" type="warning" plain @click="openShopCorrection(store.automation)">
          重新配置
        </el-button>
      </div>

      <template v-if="store.auth.authenticated">
        <div class="chaos-subpanel">
          <el-form label-width="92px" label-position="left" class="chaos-config-form">
            <el-form-item label="赛季">
              <div class="chaos-inline-row">
                <strong>{{ currentLeagueLabel }}</strong>
                <el-button size="small" plain @click="$router.push(settingsRoute('general'))">修改全局赛季</el-button>
              </div>
            </el-form-item>
            <el-form-item label="仓库页">
              <ShopStashTabConfigurationField
                :tabs="store.supportedTabs"
                :selected-tab-ids="store.settings.selectedTabIds"
                :league="store.league"
                :loading="store.busy"
                @update:selected-tab-ids="saveStashTabs"
                @update-folder="saveStashTabFolder"
                @refresh="loadStashTabs"
              />
            </el-form-item>
            <el-form-item label="配方选项">
              <el-checkbox
                :model-value="store.settings.includeIdentified"
                @change="value => store.updateSetting('includeIdentified', value)"
              >
                允许已鉴定装备（完整套装可能只产出 1 个对应通货）
              </el-checkbox>
            </el-form-item>
            <el-form-item v-if="!readOnly" label="仓库网格">
              <div class="shared-grid-summary">
                <div class="shared-grid-chips">
                  <span v-for="entry in calibrationOptions" :key="entry.key" class="shared-grid-chip">
                    <span>{{ entry.label }}</span>
                    <el-tag size="small" :type="store.stashGridCalibration[entry.key] ? 'success' : 'warning'">
                      {{ store.stashGridCalibration[entry.key] ? '已校准' : '未校准' }}
                    </el-tag>
                  </span>
                </div>
                <div class="shared-grid-meta">
                  <span class="muted">与上方仓库自动取件共用区域（普通与大型共用）。</span>
                  <el-button size="small" plain @click="emit('locate-grid-calibration')">
                    前往网格校准
                  </el-button>
                </div>
              </div>
            </el-form-item>
          </el-form>

          <div v-if="!readOnly && store.missingCalibrationLabels.length" class="configuration-correction-alert">
            <el-alert
              :title="`已选仓库还需要校准：${store.missingCalibrationLabels.join('、')}`"
              type="warning"
              :closable="false"
              show-icon
            />
            <el-button size="small" type="warning" plain @click="emit('locate-grid-calibration')">
              去校准
            </el-button>
          </div>
          <ModuleInterfaceTemplatesCollapsible
            v-if="!readOnly"
            class="recipe-templates-section"
            title="界面识别模板"
            :template-types="['stashTitle', 'inventoryTitle']"
            :columns="2"
            :bordered="false"
          />
        </div>

        <div v-if="store.snapshot" class="chaos-subpanel">
          <div class="card-header">
            <strong class="subpanel-title">商店配方状态</strong>
            <span class="muted">更新于 {{ formatTime(store.snapshot.fetchedAt) }}</span>
          </div>

          <p class="muted">各配方独立预览，数量不可直接相加；每次只取当前选中的一种配方。</p>
          <div class="recipe-grid">
            <button
              v-for="recipe in recipeCards"
              :key="recipe.id"
              type="button"
              class="recipe-card"
              :class="{ active: store.settings.activeRecipeId === recipe.id }"
              @click="store.setActiveRecipe(recipe.id)"
            >
              <strong>{{ recipe.label }}</strong>
              <span>{{ recipe.kind === 'set' ? `${recipe.fullSetCount} 套` : `${recipe.candidateCount} 件` }}</span>
              <small>预计 {{ recipe.rewardTotal }}</small>
            </button>
          </div>

          <div v-if="activeRecipe?.kind === 'set'" class="summary-grid block">
            <div class="summary-item primary"><strong>{{ activeRecipe.fullSetCount }}</strong><span>完整套装</span></div>
            <div class="summary-item"><strong>{{ activeRecipe.rewardTotal }}</strong><span>预计{{ activeRecipe.label }}</span></div>
            <div v-for="entry in countEntries" :key="entry.key" class="summary-item">
              <strong>{{ entry.count }}</strong><span>{{ entry.label }}</span>
            </div>
          </div>

          <div v-else-if="activeRecipe" class="single-section block">
            <div class="card-header">
              <span>候选物品（默认全选，可在取件前取消）</span>
              <el-tag type="info">已选 {{ store.activeSelectedItemIds.length }} / {{ activeRecipe.candidateCount }}</el-tag>
            </div>
            <el-checkbox-group
              :model-value="store.activeSelectedItemIds"
              class="single-list"
              @change="ids => store.setSelectedItemIds(store.settings.activeRecipeId, ids)"
            >
              <label v-for="item in activeRecipe.candidates" :key="item.id" class="single-row">
                <el-checkbox :value="item.id" />
                <span>{{ item.name || item.baseType || item.typeLine }}</span>
                <span class="muted">{{ item.tabName }} · ({{ item.x }}, {{ item.y }})</span>
                <code>{{ item.socketSignature }}</code>
                <el-tag size="small">+{{ item.reward }} {{ activeRecipe.label }}</el-tag>
              </label>
            </el-checkbox-group>
            <el-empty v-if="!activeRecipe.candidateCount" description="当前仓库没有匹配物品" :image-size="64" />
          </div>

          <p v-if="store.snapshot.diagnostics" class="diagnostic-line">
            仓库数组 {{ store.snapshot.diagnostics.sourceArrayItemCount }} 件，
            已归一化 {{ store.snapshot.diagnostics.receivedItemCount }} 件，
            已识别装备类别 {{ store.snapshot.diagnostics.recognizedItemCount }} 件，
            稀有 {{ store.snapshot.diagnostics.rareItemCount }} 件，
            60级以上 {{ store.snapshot.diagnostics.level60ItemCount }} 件，
            最终候选 {{ store.snapshot.diagnostics.eligibleItemCount }} 件。
          </p>

          <el-alert
            v-if="diagnosticWarning"
            class="block"
            :title="diagnosticWarning"
            type="warning"
            :closable="false"
            show-icon
          />

          <el-alert
            v-if="store.settings.activeRecipeId === 'chaos' && activeRecipe?.needsLowLevel"
            class="block"
            title="部位已齐，但缺少物品等级 60–74 的装备；当前组合会成为富豪石配方。"
            type="warning"
            :closable="false"
            show-icon
          />

          <div v-if="activeRecipe?.kind === 'set'" class="missing-list block">
            <span>下一套缺件：</span>
            <el-tag v-for="entry in missingEntries" :key="entry.key" type="danger">
              {{ entry.label }} × {{ entry.count }}
            </el-tag>
            <el-tag v-if="!missingEntries.length" type="success">已满足</el-tag>
          </div>

          <div class="automation-controls block">
            <label v-if="activeRecipe?.kind === 'set'">
              取出套数
              <el-input-number
                :model-value="store.settings.targetSetCount"
                :min="1"
                :max="Math.max(1, activeRecipe?.fullSetCount || 0)"
                @change="value => store.updateSetting('targetSetCount', value)"
              />
            </label>
            <span v-else-if="activeRecipe" class="muted">
              将取出已勾选的 {{ store.activeSelectedItemIds.length }} 件{{ activeRecipe.label }}候选
            </span>
          </div>

          <el-progress
            v-if="store.automation.totalItems"
            :percentage="automationProgress"
            :status="store.automation.status === 'completed' ? 'success' : undefined"
          />
        </div>
      </template>
    </div>
  </el-card>
</template>

<script setup>
import { computed } from 'vue'
import { currentServer, canUseGameInput } from '../../utils/serverContext.js'
import { useChaosRecipeStore } from '../../stores/chaosRecipe.js'
import { settingsRoute } from '@/router/settingsNavigation'
import ShopStashTabConfigurationField from '@/components/configuration/ShopStashTabConfigurationField.vue'
import ModuleInterfaceTemplatesCollapsible from '@/components/configuration/ModuleInterfaceTemplatesCollapsible.vue'
import { CONFIGURATION_ACTIONS, CONFIGURATION_MODULES } from '@/domains/configurationGuide/configurationIssues.js'
import { configurationIssueFromFailure } from '@/domains/configurationGuide/configurationFailures.js'
import { openConfigurationCorrectionGuide } from '@/domains/configurationGuide/configurationCorrection.js'
import { VENDOR_RECIPE_CATALOG, VENDOR_RECIPE_IDS } from '../../../electron/modules/chaosRecipe/engine.js'

const emit = defineEmits(['locate-grid-calibration'])
const readOnly = !canUseGameInput('recipe')
const store = useChaosRecipeStore()
const calibrationOptions = [
  { key: 'root', label: '文件夹外仓库', size: '普通/大型共用' },
  { key: 'folder', label: '文件夹内仓库', size: '普通/大型共用' }
]
const labels = {
  bodyArmour: '胸甲',
  helmet: '头盔',
  gloves: '手套',
  boots: '鞋子',
  belt: '腰带',
  amulet: '项链',
  ring: '戒指',
  oneHandWeapon: '一手/盾',
  twoHandWeapon: '双手',
  weapon: '武器组合',
  lowLevel: '60–74级装备',
  levelBand: '目标物等装备'
}

const currentLeagueLabel = computed(() =>
  store.leagues.find(item => item.id === store.league)?.name || store.league || '未设置'
)
const activeRecipe = computed(() => store.activeRecipe)
const recipeCards = computed(() => VENDOR_RECIPE_IDS.map((id) => ({
  ...VENDOR_RECIPE_CATALOG[id],
  ...(store.snapshot?.recipes?.[id] || { fullSetCount: 0, candidateCount: 0, rewardTotal: 0 })
})))
const countEntries = computed(() => Object.entries(activeRecipe.value?.counts || {}).map(([key, count]) => ({
  key, count, label: labels[key] || key
})))
const missingEntries = computed(() => Object.entries(activeRecipe.value?.missing || {})
  .filter(([, count]) => count > 0)
  .map(([key, count]) => ({ key, count, label: labels[key] || key })))
const automationProgress = computed(() => Math.min(100, Math.round(
  Number(store.automation.completedItems || 0) * 100 / Math.max(1, Number(store.automation.totalItems || 0))
)))
const shopErrorCorrectionIssue = computed(() => configurationIssueFromFailure({
  moduleId: CONFIGURATION_MODULES.shop,
  actionId: CONFIGURATION_ACTIONS.start,
  ...store.error
}))
const shopAutomationCorrectionIssue = computed(() => configurationIssueFromFailure({
  moduleId: CONFIGURATION_MODULES.shop,
  actionId: CONFIGURATION_ACTIONS.start,
  failureCode: store.automation.failureCode || store.automation.code,
  configurationIssueId: store.automation.configurationIssueId,
  message: store.automation.reason
}))
const diagnosticWarning = computed(() => {
  const diagnostic = store.snapshot?.diagnostics
  if (!diagnostic) return ''
  if (!diagnostic.sourceArrayItemCount) {
    return '国服旧接口返回了 0 件物品；请确认赛季、仓库页和账号正确，并在游戏中切换一次区域后重试。'
  }
  if (!diagnostic.receivedItemCount) return '接口返回了物品数组，但当前国服响应结构无法归一化。'
  if (!diagnostic.recognizedItemCount) return '仓库物品已读取，但装备类别全部无法识别。'
  if (!diagnostic.eligibleItemCount && diagnostic.identifiedExcludedCount) {
    return `已读取装备，但有 ${diagnostic.identifiedExcludedCount} 件因“已鉴定”被排除；如需计入，请开启“允许已鉴定装备”。`
  }
  if (diagnostic.unrecognizedRareLevel60Count) {
    return `另有 ${diagnostic.unrecognizedRareLevel60Count} 件 60 级以上稀有物品无法识别装备类别，已安全忽略。`
  }
  return ''
})

const formatTime = (value) => value ? new Date(value).toLocaleTimeString() : ''

async function toggleEnabled(enabled) {
  try {
    const result = await store.setEnabled(enabled)
    if (result?.configurationRequired) return
    ElMessage.success(enabled ? '商店配方游戏内控制已开启' : '商店配方游戏内控制已关闭')
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function saveStashTabs(selectedTabIds) {
  try { await store.updateSetting('selectedTabIds', selectedTabIds.map(String)) }
  catch (error) { ElMessage.error(error.message) }
}

async function saveStashTabFolder({ tabId, inFolder }) {
  try { await store.updateTabFolderState(tabId, inFolder) }
  catch (error) { ElMessage.error(error.message) }
}

async function loadStashTabs() {
  try { await store.loadTabs() }
  catch (error) { ElMessage.error(error.message) }
}

function openShopCorrection(failure) {
  openConfigurationCorrectionGuide({
    moduleId: CONFIGURATION_MODULES.shop,
    actionId: CONFIGURATION_ACTIONS.start,
    title: '重新配置商城配方',
    failure: {
      failureCode: failure?.failureCode || failure?.code,
      configurationIssueId: failure?.configurationIssueId,
      message: failure?.message || failure?.reason
    },
    collect: () => store.collectConfiguration(CONFIGURATION_ACTIONS.start)
  })
}
</script>

<style scoped lang="less">
.chaos-recipe-card {
  margin-bottom: 0;
  box-shadow: none;
  border: 1px solid var(--border-base);
}
.chaos-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
}
.chaos-top-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  flex-wrap: wrap;
}
.chaos-top-main,
.chaos-enable-row,
.chaos-account-meta,
.chaos-top-actions,
.chaos-inline-row,
.card-header,
.automation-controls,
.missing-list {
  display: flex;
  align-items: center;
  gap: 10px 14px;
  flex-wrap: wrap;
}
.chaos-top-main {
  gap: 12px 24px;
}
.chaos-enable-label,
.chaos-meta-label {
  font-size: 14px;
  color: var(--text-regular);
  white-space: nowrap;
}
.chaos-top-actions .el-button {
  margin-left: 0;
}
.resume-label {
  max-width: 205px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.chaos-intro {
  margin: 0;
}
.chaos-subpanel {
  display: grid;
  gap: 12px;
  padding: 16px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface-2, var(--bg-secondary)) 68%, var(--surface-1, var(--bg-primary)));
}
.chaos-config-form :deep(.el-form-item:last-child) {
  margin-bottom: 0;
}
.subpanel-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}
.shared-grid-summary {
  display: grid;
  gap: 8px;
  width: 100%;
}
.shared-grid-chips,
.shared-grid-meta {
  display: flex;
  align-items: center;
  gap: 8px 14px;
  flex-wrap: wrap;
}
.shared-grid-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-primary);
}
.card-header {
  justify-content: space-between;
}
.block {
  margin-top: 2px;
}
.muted {
  color: var(--text-secondary);
  font-size: 13px;
  margin: 0;
}
.diagnostic-line {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
}
.summary-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(100px, 1fr));
  gap: 10px;
}
.recipe-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(124px, 1fr));
  gap: 10px;
}
.recipe-card {
  display: grid;
  gap: 4px;
  padding: 12px;
  color: var(--text-primary);
  text-align: left;
  border: 1px solid var(--border-lighter);
  border-radius: 8px;
  background: var(--surface-1, var(--bg-primary));
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.recipe-card:hover {
  border-color: var(--el-color-primary-light-5);
}
.recipe-card.active {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
}
.recipe-card span,
.recipe-card small {
  color: var(--text-secondary);
}
.single-list {
  display: grid;
  gap: 8px;
  margin-top: 10px;
}
.single-row {
  display: grid;
  grid-template-columns: auto minmax(140px, 1fr) minmax(140px, auto) minmax(90px, auto) auto;
  gap: 10px;
  align-items: center;
  padding: 9px 10px;
  border: 1px solid var(--border-lighter);
  border-radius: 6px;
  background: var(--surface-1, var(--bg-primary));
}
.single-row code {
  color: var(--el-color-primary);
}
.summary-item {
  padding: 12px;
  border-radius: 8px;
  background: var(--surface-1, var(--bg-primary));
  text-align: center;
}
.summary-item strong,
.summary-item span {
  display: block;
}
.summary-item strong {
  font-size: 22px;
}
.summary-item span {
  margin-top: 4px;
  color: var(--text-secondary);
  font-size: 12px;
}
.summary-item.primary {
  box-shadow: inset 0 0 0 1px var(--el-color-primary);
  color: var(--el-color-primary);
}
.automation-controls label {
  display: flex;
  align-items: center;
  gap: 8px;
}
.configuration-correction-alert {
  display: flex;
  align-items: center;
  gap: 10px;
}
.configuration-correction-alert :deep(.el-alert) {
  min-width: 0;
  flex: 1;
}
.recipe-templates-section {
  margin-top: 12px;
}
@media (max-width: 720px) {
  .single-row {
    grid-template-columns: auto minmax(0, 1fr);
  }
}
</style>
