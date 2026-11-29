<template>
  <div class="puzzle-page primary-page primary-page__scroll primary-page__content">
    <div class="page-heading">
      <div>
        <h2>过期赛季 <el-tag size="small">S30 赛季玩法归档</el-tag></h2>
      </div>
    </div>

    <el-tabs v-model="activeLegacyTab" class="legacy-season-tabs" @tab-change="handleLegacyTabChange">
      <el-tab-pane label="S30 海图" name="s30-chart">

    <div v-if="error" class="status-alert status-alert--action">
      <el-alert :title="error.message" type="error" show-icon :closable="false" />
      <el-button v-if="puzzleCorrectionIssue" type="warning" plain @click="openPuzzleCorrection">
        重新配置
      </el-button>
    </div>
    <el-alert
      v-else-if="!regionMetadata"
      title="首次使用请先框选完整的 6×10 碎片仓库。"
      description="标定两个仓库页签后，点击识别按钮会自动切换并读取两页。"
      type="info"
      show-icon
      :closable="false"
      class="status-alert"
    />

    <el-row class="configuration-grid app-grid" :gutter="16">
      <el-col v-for="config in regionConfigs" :key="config.type" :xs="24" :md="12" class="configuration-column">
        <article class="configuration-card" :class="{ ready: config.state?.valid }">
        <div class="configuration-heading">
          <strong>{{ config.label }}</strong>
          <div class="configuration-actions">
            <el-tag :type="config.state?.valid ? 'success' : config.metadata ? 'danger' : 'warning'" size="small">{{ config.state?.valid ? '有效' : config.metadata ? '已失效' : '未配置' }}</el-tag>
            <el-button size="small" :disabled="executing || analyzing || probingBorder" @click="pickRegion(config.type)">{{ config.pickLabel }}</el-button>
            <el-button size="small" :disabled="executing || analyzing || probingBorder || !config.metadata" :title="clearRegionTitle(config)" @click="clearRegion(config.type)">清空已选</el-button>
            <el-button text size="small" @click="toggleRegion(config.type)">{{ regionExpanded[config.type] ? '收起' : '展开' }}</el-button>
          </div>
        </div>
        <el-collapse-transition>
          <div v-show="regionExpanded[config.type]" class="configuration-body">
            <div class="preview-shell">
              <div
                v-if="config.preview"
                class="preview-stage"
                :style="{ '--columns': config.columns, '--rows': config.rows, '--preview-aspect': config.aspect, '--preview-width': `${config.aspect * 220}px` }"
              >
                <img :src="config.preview" :alt="`${config.label}截图预览`">
                <i class="preview-grid" />
              </div>
              <el-empty
                v-else
                :description="config.metadata ? '预览不可用，请重新框选' : '等待截图'"
                :image-size="72"
                class="preview-empty"
              />
            </div>
            <small v-if="config.type === 'inventory' && regionMetadata">
              {{ config.text }} · 网格对齐：{{ gridAlignmentLabel }}<template v-if="gridAlignmentWarning">，建议重新框选</template> · {{ config.state?.message }}
            </small>
            <small v-else>{{ config.text }} · {{ config.state?.message }}</small>
            <div v-if="config.type === 'inventory'" class="tab-point-settings">
              <span v-for="page in [1, 2]" :key="page">
                第 {{ page }} 页页签：{{ tabPointText(page) }}
                <el-button size="small" :disabled="executing || analyzing || probingBorder || !regionMetadata" @click="pickTabPoint(page)">取点</el-button>
              </span>
            </div>
          </div>
        </el-collapse-transition>
        </article>
      </el-col>
    </el-row>
    <div v-if="regionMetadata" class="region-line"><span>{{ emergencyStopShortcut }} 可全局紧急停止</span></div>

    <el-alert v-if="executing || ['completed', 'stopped', 'error'].includes(execution.status)" :type="execution.status === 'completed' ? 'success' : execution.status === 'error' ? 'error' : 'info'" :closable="false" show-icon class="status-alert" :title="executionText" />

    <div class="count-strip">
      <div v-for="option in typeOptions" :key="option.value" class="count-card">
        <PuzzleGlyph :type="option.value" />
        <span>{{ option.label }}</span>
        <strong>{{ counts[option.value] }}</strong>
      </div>
      <div class="count-card total" :class="{ insufficient: result.error === 'INSUFFICIENT_FRAGMENTS' }">
        <span>可用总数</span>
        <strong>{{ occupiedCount }}</strong>
      </div>
    </div>

    <el-row class="workspace app-grid" :gutter="16">
      <el-col :xs="24" :lg="12"><el-card class="inventory-card" shadow="never">
        <template #header>
          <div class="inventory-card-header">
            <div class="inventory-card-heading">
              <span class="inventory-card-title">
                <strong>碎片仓库</strong>
                <el-tooltip content="点击格子“修正类型”，右键“逆时针旋转角度”；点击格子右上角锁按钮可将该格排除在计算和自动放入之外" placement="top" effect="dark">
                  <el-icon class="inventory-help-icon" tabindex="0" aria-label="查看碎片仓库操作说明"><QuestionFilled /></el-icon>
                </el-tooltip>
              </span>
              <el-button size="small" :disabled="executing || analyzing || probingBorder || !hasInventoryResults" @click="clearAllInventoryPages">清空两页结果</el-button>
            </div>
            <div class="inventory-card-toolbar">
              <div class="inventory-toolbar-group">
                <span class="inventory-toolbar-label">
                  本机校准
                  <el-tooltip content="逐项核对不确定格或人工修正，保存后立即更新仓库并用于后续识别" placement="top" effect="dark">
                    <el-icon class="inventory-help-icon" tabindex="0" aria-label="查看本机校准说明"><QuestionFilled /></el-icon>
                  </el-tooltip>
                </span>
                <el-button size="small" type="primary" plain :disabled="!calibrationQueueCount || analyzing || executing" @click="guidedCalibrationVisible = true">
                  校准本机素材（{{ calibrationQueueCount }}）
                </el-button>
                <el-button size="small" @click="calibrationDialogVisible = true">素材管理（{{ calibrationSamples.length }}）</el-button>
              </div>
              <div class="inventory-toolbar-group">
                <span class="inventory-toolbar-label">识别结果</span>
                <el-button type="primary" size="small" :loading="analyzing" :disabled="executing || probingBorder" @click="startAnalysis">
                  {{ analyzing ? (analysisProgressText || '正在自动识别…') : '自动识别两页' }}
                </el-button>
                <el-radio-group v-model="selectedInventoryPage" class="inventory-page-tabs" size="small" :disabled="analyzing || executing">
                  <el-radio-button :value="1">第1页</el-radio-button>
                  <el-radio-button :value="2">第2页</el-radio-button>
                </el-radio-group>
                <el-tag :type="currentPageState.recognized ? 'success' : 'info'">
                  {{ currentPageState.recognized ? `可用 ${currentPageAvailableCount} 块` : '未识别' }}
                </el-tag>
                <el-tag v-if="currentPageLockedCount" type="warning">已锁定 {{ currentPageLockedCount }} 格</el-tag>
                <el-tag v-if="uncertainCount" type="warning">{{ uncertainCount }} 格待确认</el-tag>
              </div>
            </div>
          </div>
        </template>

        <div class="inventory-grid">
          <el-tooltip
            v-for="slot in slots"
            :key="`${slot.row}-${slot.column}`"
            placement="top"
            effect="dark"
            :show-after="200"
            :disabled="!slot.occupied && !slot.candidate && !slot.calibrated && !isSlotLocked(slot)"
          >
            <template #content>
              <div v-for="(line, index) in slotTooltipLines(slot)" :key="`${index}-${line}`" class="mod-tooltip-line">{{ line }}</div>
            </template>
            <div class="inventory-slot-shell">
              <el-dropdown
                trigger="click"
                :disabled="executing"
                @command="updateSlot(slot, $event)"
              >
                <button
                  class="inventory-slot"
                  :class="{
                    empty: !slot.occupied && !slot.candidate,
                    candidate: slot.candidate && !slot.occupied,
                    uncertain: slot.uncertain,
                    corrected: slot.corrected,
                    locked: isSlotLocked(slot),
                    selected: sourceCellBySlot.has(slotKey(slot))
                  }"
                  :disabled="executing"
                  @contextmenu.prevent="rotateSlot(slot)"
                >
                  <PuzzleGlyph v-if="slot.occupied" :type="slot.type" :orientation="slot.orientation" />
                  <span v-else-if="slot.candidate" class="candidate-mark">?</span>
                  <span v-else class="empty-mark">·</span>
                  <em v-if="slot.occupied && slot.uncertain" class="uncertain-mark">?</em>
                  <em v-if="slot.occupied && slot.mods?.status === 'unknown'" class="mod-unknown-mark" aria-label="词缀未知">词?</em>
                  <em v-if="slot.calibrated" class="calibration-mark">校</em>
                  <em v-if="slot.occupied" class="orientation-badge">{{ slot.orientation }}°</em>
                  <b v-if="sourceCellBySlot.has(slotKey(slot))" class="source-index">
                    {{ sourceCellBySlot.get(slotKey(slot)) + 1 }}
                  </b>
                </button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item command="empty" :disabled="slot.typeSource === 'copy'">空格</el-dropdown-item>
                    <el-dropdown-item v-for="option in typeOptions" :key="option.value" :command="option.value" :disabled="slot.typeSource === 'copy' && option.value !== slot.type">
                      {{ option.label }}
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
              <button
                class="slot-lock-button"
                :class="{ active: isSlotLocked(slot) }"
                :disabled="executing || resumeIndex > 0"
                :title="lockButtonTitle(slot)"
                :aria-label="lockButtonTitle(slot)"
                @click.stop="toggleSlotLock(slot)"
                @contextmenu.stop.prevent
              >
                <el-icon><Lock v-if="isSlotLocked(slot)" /><Unlock v-else /></el-icon>
              </button>
            </div>
          </el-tooltip>
        </div>

        <div v-if="warnings.length" class="warning-summary">
          <el-icon><Warning /></el-icon>
          {{ warnings.slice(0, 3).map(item => item.message || item).join('；') }}
          <span v-if="warnings.length > 3">等 {{ warnings.length }} 条</span>
        </div>
      </el-card></el-col>

      <el-col :xs="24" :lg="12"><el-card class="solution-card" shadow="never">
        <template #header>
          <div class="solution-card-header">
            <div class="card-title">
              <span>最优方案</span>
              <el-tag v-if="solutionFeedback" type="warning">无可用方案</el-tag>
              <span v-else-if="result.rewardDataAvailable" class="reward-score">
                <el-tag type="success">相对收益 {{ result.rewardScore }}</el-tag>
                <el-tooltip :content="relativeRewardHelp" placement="top" effect="dark" popper-class="relative-reward-popper">
                  <el-icon class="reward-help-icon" tabindex="0" aria-label="查看相对收益说明"><QuestionFilled /></el-icon>
                </el-tooltip>
              </span>
              <el-tag v-else-if="result.score !== null" type="success">外周出口 {{ result.score }}</el-tag>
            </div>
            <div class="solution-actions">
              <el-select v-model="selectedRewardStrategy" size="small" class="reward-strategy" :disabled="executing || analyzing || probingBorder || resumeIndex > 0" :title="resumeIndex > 0 ? '请先继续完成当前自动放入方案' : ''">
                <el-option v-for="strategy in VOYAGE_REWARD_MODE_OPTIONS" :key="strategy.id" :value="strategy.id" :label="strategy.label" />
              </el-select>
              <small v-if="rewardStrategy === 'auto' && effectiveRewardStrategyLabel" class="effective-reward-strategy">当前自动选择：{{ effectiveRewardStrategyLabel }}</small>
            </div>
          </div>
        </template>

        <el-alert
          v-if="solutionFeedback"
          :title="solutionFeedback.title"
          :description="solutionFeedback.description"
          type="warning"
          show-icon
          :closable="false"
          class="solution-feedback"
        />

        <div class="solution-guidance">
          <div class="exit-controls">
            <div class="exit-copy">
              <div class="exit-title-row">
                <strong>边缘词缀</strong>
              </div>
              <p class="exit-help">左键点击出口可修改对应边缘词缀；悬停查看当前内容，绿色表示当前方案已连接。</p>
            </div>
          </div>
          <div class="reward-strategy-note">
            <strong>方案说明</strong>
            <p>
              {{ activeRewardStrategy.description }}
              <template v-if="result.rewardDataAvailable">当前按已识别词缀计算相对收益，包含自身、相邻、全航行与边缘影响；该分数只用于方案比较，不是通货估价。</template>
              <template v-else>识别碎片或边缘词缀后启用收益优化；当前仍按外周出口生成方案。</template>
            </p>
          </div>
        </div>
        <div class="solution-shell">
            <div class="horizontal-exits top-exits">
                <el-tooltip v-for="id in northExits" :key="id" placement="top" effect="dark" :show-after="200" :disabled="!edgeModLines(id).length">
                    <template #content>
                        <div v-for="line in edgeModLines(id)" :key="line" class="mod-tooltip-line">{{ line }}</div>
                    </template>
                    <button :disabled="borderModEditingDisabled" :class="exitClasses(id)" :title="exitTitle(id)" @click="openBorderModDialog(id)" @contextmenu.prevent>{{ id }}</button>
                </el-tooltip>
            </div>
            <div class="solution-middle">
              <div class="vertical-exits">
                <el-tooltip v-for="id in westExits" :key="id" placement="left" effect="dark" :show-after="200" :disabled="!edgeModLines(id).length">
                    <template #content>
                        <div v-for="line in edgeModLines(id)" :key="line" class="mod-tooltip-line">{{ line }}</div>
                    </template>
                    <button :disabled="borderModEditingDisabled" :class="exitClasses(id)" :title="exitTitle(id)" @click="openBorderModDialog(id)" @contextmenu.prevent>{{ id }}</button>
                </el-tooltip>
              </div>
              <div class="solution-grid">
                <el-tooltip
                  v-for="cell in displayCells"
                  :key="cell.index"
                  placement="top"
                  effect="dark"
                  :show-after="200"
                  :disabled="!cell.mask || !solutionCellSlot(cell.index)"
                >
                  <template #content>
                    <div v-for="(line, index) in solutionCellTooltipLines(cell)" :key="`${index}-${line}`" class="mod-tooltip-line">{{ line }}</div>
                  </template>
                  <div class="solution-cell" :class="{ placeholder: !cell.mask }">
                    <PuzzleGlyph v-if="cell.mask" :mask="cell.mask" />
                    <span>{{ cell.index + 1 }}</span>
                  </div>
                </el-tooltip>
              </div>
              <div class="vertical-exits">
                <el-tooltip v-for="id in eastExits" :key="id" placement="right" effect="dark" :show-after="200" :disabled="!edgeModLines(id).length">
                    <template #content>
                        <div v-for="line in edgeModLines(id)" :key="line" class="mod-tooltip-line">{{ line }}</div>
                    </template>
                    <button :disabled="borderModEditingDisabled" :class="exitClasses(id)" :title="exitTitle(id)" @click="openBorderModDialog(id)" @contextmenu.prevent>{{ id }}</button>
                </el-tooltip>
              </div>
            </div>
            <div class="horizontal-exits bottom-exits">
                <el-tooltip v-for="id in southExits" :key="id" placement="bottom" effect="dark" :show-after="200" :disabled="!edgeModLines(id).length">
                    <template #content>
                        <div v-for="line in edgeModLines(id)" :key="line" class="mod-tooltip-line">{{ line }}</div>
                    </template>
                    <button :disabled="borderModEditingDisabled" :class="exitClasses(id)" :title="exitTitle(id)" @click="openBorderModDialog(id)" @contextmenu.prevent>{{ id }}</button>
                </el-tooltip>
            </div>
        </div>

        <template v-if="currentSolution">
          <div class="solution-meta">
            <span v-for="option in typeOptions" :key="option.value">
              {{ option.label }} {{ currentSolution.usage[option.value] }}
            </span>
          </div>
          <div class="solution-pager">
            <el-button :disabled="executing || solutionIndex === 0" @click="previousSolution">上一个</el-button>
            <span>第 {{ solutionIndex + 1 }} / {{ result.solutions.length }} 个展示方案</span>
            <el-button :disabled="executing || solutionIndex + 1 >= result.solutions.length" @click="nextSolution">下一个</el-button>
          </div>
        </template>
        <div class="chart-action-stack">
          <div class="chart-steps">
            <span>① 点击「识别边缘词缀」</span>
            <span>② 点击「自动放入」</span>
            <span>③ 点击「当前海图已完成」，扣除已使用的碎片</span>
          </div>
          <div class="chart-complete-row">
            <el-button type="primary" :loading="probingBorder && !borderProbeProgressText" :disabled="probingBorder || executing || analyzing || resumeIndex > 0" :title="probeBorderBlockedTitle" @click="handleProbeBorderMods">{{ probingBorder && borderProbeProgressText ? borderProbeProgressText : '识别边缘词缀' }}</el-button>
            <el-button v-if="!executing" type="success" :disabled="autoPlaceButtonDisabled" :title="autoPlaceButtonTitle" @click="startAutoPlacement">
              {{ resumeIndex > 0 ? `继续自动放入（第 ${resumeIndex + 1} 格）` : '自动放入' }}
            </el-button>
            <el-button v-else type="danger" @click="stopAutoPlacement">停止自动放入</el-button>
            <el-button type="warning" :disabled="executing || analyzing || probingBorder || solving || !currentSolution" @click="completeCurrentChart">当前海图已完成</el-button>
          </div>
          <div class="chart-action-options">
            <el-checkbox :model-value="autoProbeBorderMods" @change="handleAutoProbeChange">完成后自动识别</el-checkbox>
            <small v-if="!executing && !canAutoPlace" class="auto-blocked-reason">{{ autoPlaceBlockedReason }}</small>
          </div>
        </div>
        <p v-if="currentSolution" class="total-note">
          同分最优方案共 {{ result.totalOptimalCount }} 个<span v-if="result.truncated">，仅展示前 100 个</span>。
          仓库中高亮的 9 格分别对应方案编号 1–9。
        </p>

        <el-empty v-if="!currentSolution" :description="emptyDescription" />
        <div v-if="loadingVisible" class="solution-loading-mask">
          <div class="solution-loading-spinner">
            <el-icon class="is-loading"><Loading /></el-icon>
            <span>正在计算最优方案…</span>
          </div>
        </div>
      </el-card></el-col>
    </el-row>

    <el-dialog v-model="borderModDialogVisible" :title="borderModDialogTitle" width="620px" destroy-on-close>
      <el-form label-position="top">
        <el-form-item label="边缘词缀">
          <el-select
            v-model="selectedBorderModIndex"
            class="border-mod-select"
            filterable
            placeholder="输入关键词联想边缘词缀"
            popper-class="border-mod-select-popper"
          >
            <el-option
              v-for="option in borderModOptions"
              :key="option.index"
              :label="option.label"
              :value="option.index"
            >
              <div class="border-mod-option">
                <span v-for="line in option.mod.lines" :key="line">{{ line }}</span>
              </div>
            </el-option>
          </el-select>
        </el-form-item>
      </el-form>
      <p class="border-mod-dialog-help">只能选择边缘词缀目录中的完整词缀；重新识别边缘词缀后，本次手工修改会被最新识别结果覆盖。</p>
      <template #footer>
        <el-button type="danger" plain :disabled="savingBorderMod || !activeBorderEdgeHasContent" @click="clearBorderMod">清空词缀</el-button>
        <el-button :disabled="savingBorderMod" @click="borderModDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="savingBorderMod" :disabled="selectedBorderModIndex === null" @click="saveBorderMod">确认</el-button>
      </template>
    </el-dialog>

    <PuzzleCalibrationWizard v-model="guidedCalibrationVisible" />

    <el-dialog v-model="calibrationDialogVisible" title="海图本机校准素材管理" width="680px">
      <el-empty v-if="!calibrationSamples.length" description="尚未保存校准素材" :image-size="72" />
      <el-table v-else :data="calibrationSamples" max-height="420">
        <el-table-column label="图块" width="76">
          <template #default="scope"><img class="calibration-thumbnail" :src="scope.row.tileDataUrl" alt="海图校准图块"></template>
        </el-table-column>
        <el-table-column label="标签" width="130">
          <template #default="scope">{{ calibrationLabel(scope.row.labelMask) }}</template>
        </el-table-column>
        <el-table-column label="来源">
          <template #default="scope">第 {{ scope.row.page }} 页 · {{ scope.row.row + 1 }} 行 {{ scope.row.column + 1 }} 列</template>
        </el-table-column>
        <el-table-column label="操作" width="90">
          <template #default="scope"><el-button text type="danger" @click="removeCalibration(scope.row)">删除</el-button></template>
        </el-table-column>
      </el-table>
      <template #footer>
        <el-button type="danger" plain :disabled="!calibrationSamples.length" @click="resetCalibration">重置全部</el-button>
        <el-button @click="calibrationDialogVisible = false">关闭</el-button>
      </template>
    </el-dialog>
      </el-tab-pane>
      <el-tab-pane label="S30 海图制作" name="s30-chart-rolling">
        <ChartRollingTab />
      </el-tab-pane>
      <el-tab-pane label="S30 永火接收舱" name="s30-allflame">
        <AllflameReceiverTab />
      </el-tab-pane>
    </el-tabs>

    <PageHelpDrawer :topics="helpTopics" />
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Loading, Lock, QuestionFilled, Unlock, Warning } from '@element-plus/icons-vue'
import PageHelpDrawer from '@/domains/help/PageHelpDrawer.vue'
import { moduleHelpTopicsById } from '@/domains/help/helpContent.js'
import PuzzleGlyph from './PuzzleGlyph.vue'
import PuzzleCalibrationWizard from './PuzzleCalibrationWizard.vue'
import ChartRollingTab from './ChartRollingTab.vue'
import AllflameReceiverTab from './AllflameReceiverTab.vue'
import { readPersistentTab, writePersistentTab } from '@/utils/tabPersistence'
import { VOYAGE_REWARD_MODE_OPTIONS } from './voyageRewards.js'
import { BORDER_CHART_MODS } from '../../data/chartModsData.js'
import { usePuzzleStore } from '../../stores/puzzle.js'
import { useSettingsStore } from '../settings/settingsStore.js'
import { formatBorderProbeFeedback, fragmentModTooltipLines } from '../../utils/chartModPresentation.js'
import { isEmergencyCancellation } from '../../utils/emergencyStopResult.js'
import { typeForMask } from './solver.js'
import { collectPuzzleConfigurationIssues, CONFIGURATION_ACTIONS, CONFIGURATION_MODULES } from '@/domains/configurationGuide/configurationIssues.js'
import { configurationIssueFromFailure } from '@/domains/configurationGuide/configurationFailures.js'
import { openConfigurationCorrectionGuide } from '@/domains/configurationGuide/configurationCorrection.js'

const store = usePuzzleStore()
const settingsStore = useSettingsStore()
const helpTopics = moduleHelpTopicsById('puzzle')
const LEGACY_TAB_STORAGE_KEY = 'legacySeason.activeTab'
const LEGACY_TABS = ['s30-chart', 's30-chart-rolling', 's30-allflame']
const activeLegacyTab = ref(readPersistentTab(LEGACY_TAB_STORAGE_KEY, LEGACY_TABS, 's30-chart'))
function handleLegacyTabChange(tab) {
  activeLegacyTab.value = writePersistentTab(LEGACY_TAB_STORAGE_KEY, tab, LEGACY_TABS, 's30-chart')
}
const {
  regionMetadata,
  inventoryRegionMetadata,
  atlasRegionMetadata,
  inventoryTabPoints,
  selectedInventoryPage,
  inventoryPages,
  lockedSlots,
  calibrationSamples,
  calibrationQueueCount,
  gridConfidence,
  previews,
  configurationStates,
  slots,
  warnings,
  edges,
  edgesRecognized,
  probingBorder,
  autoProbeBorderMods,
  rewardStrategy,
  analysisProgress,
  solutionIndex,
  solving,
  analyzing,
  error,
  result,
  counts,
  currentSolution,
  currentSourceSlots,
  execution,
  executing,
  canAutoPlace,
  autoPlaceBlockedReason,
  resumeIndex
} = storeToRefs(store)

const loadingVisible = computed(() => solving.value)
const guidedCalibrationVisible = ref(false)
const calibrationDialogVisible = ref(false)
const regionExpanded = reactive({
  inventory: !inventoryRegionMetadata.value,
  atlas: !atlasRegionMetadata.value
})

const typeOptions = [
  { value: 'endpoint', label: '单边' },
  { value: 'straight', label: '直线' },
  { value: 'corner', label: '拐角' },
  { value: 'tee', label: '三向' },
  { value: 'cross', label: '十字' }
]
const northExits = ['N0', 'N1', 'N2']
const eastExits = ['E0', 'E1', 'E2']
const southExits = ['S0', 'S1', 'S2']
const westExits = ['W0', 'W1', 'W2']
const borderModOptions = BORDER_CHART_MODS
  .map((mod, index) => ({ index, mod, label: Array.isArray(mod.lines) ? mod.lines.join('；') : '' }))
  .filter(option => option.label)
const borderModDialogVisible = ref(false)
const activeBorderExitId = ref('')
const selectedBorderModIndex = ref(null)
const savingBorderMod = ref(false)

const occupiedCount = computed(() => Object.values(counts.value).reduce((sum, count) => sum + count, 0))
const emergencyStopShortcut = computed(() => settingsStore.globalShortcuts.end)
const uncertainCount = computed(() => slots.value.filter(slot => slot.uncertain).length)
const currentPageState = computed(() => inventoryPages.value[selectedInventoryPage.value])
const currentPageAvailableCount = computed(() => slots.value.filter(slot => slot.occupied && !store.isSlotLocked(slot)).length)
const currentPageLockedCount = computed(() => lockedSlots.value.filter(slot => slot.page === selectedInventoryPage.value).length)
const hasInventoryResults = computed(() => [1, 2].some(page => inventoryPages.value[page].recognized))
const relativeRewardHelp = '相对收益是根据已识别词缀的类别、数值、作用范围（自身/相邻/全航行）及边缘增幅，结合当前策略权重计算的启发式比较分。分数越高表示按该权重更优，不代表实际掉落量或通货价格；不同策略权重口径不同，自动模式仍按界面分数直接取最高。'
const selectedRewardStrategy = computed({
  get: () => rewardStrategy.value,
  set: value => { store.setRewardStrategy(value) }
})
const activeRewardStrategy = computed(() => VOYAGE_REWARD_MODE_OPTIONS.find(strategy => strategy.id === rewardStrategy.value) || VOYAGE_REWARD_MODE_OPTIONS[1])
const effectiveRewardStrategyLabel = computed(() => VOYAGE_REWARD_MODE_OPTIONS.find(strategy => strategy.id === result.value.effectiveStrategy)?.label || '')
const gridAlignmentLabel = computed(() => gridConfidence.value == null ? '—' : gridConfidence.value >= 0.8 ? '高' : gridConfidence.value >= 0.5 ? '中' : '低')
const gridAlignmentWarning = computed(() => gridConfidence.value != null && gridConfidence.value < 0.5)
const solutionFeedback = computed(() => {
  if (result.value.error === 'INSUFFICIENT_FRAGMENTS') {
    const missingCount = Math.max(0, 9 - occupiedCount.value)
    return {
      kind: 'insufficient',
      title: '碎片不足，无法填满海图九宫格',
      description: `当前识别到 ${occupiedCount.value} 块，还差 ${missingCount} 块。请补充碎片后重新识别，或点击仓库格修正识别结果。`
    }
  }
  if (result.value.error !== 'NO_SOLUTION') return null
  return {
    kind: 'combination',
    title: '现有碎片类型组合无法拼成完整九宫格',
    description: '碎片总数已经足够，但类型组合无法形成完整连通方案。请补充其他类型，或点击仓库格修正识别结果。'
  }
})
const metadataText = metadata => {
  const region = metadata?.selectedRegion
  if (!region) return '请贴近网格外边框进行截图'
  return `${region.left}, ${region.top} · ${region.right - region.left}×${region.bottom - region.top}px · DPI ${metadata.scaleFactor} · ${metadata.capturedAt ? new Date(metadata.capturedAt).toLocaleString() : '时间未知'}`
}
const previewAspect = (metadata, columns, rows) => {
  const region = metadata?.selectedRegion
  const width = Number(region?.right) - Number(region?.left)
  const height = Number(region?.bottom) - Number(region?.top)
  return width > 0 && height > 0 ? width / height : columns / rows
}
const regionConfigs = computed(() => [
  { type: 'inventory', label: '碎片仓库 6×10', pickLabel: '框选碎片仓库', columns: 6, rows: 10, metadata: inventoryRegionMetadata.value, state: configurationStates.value.inventory, preview: previews.value.inventory, aspect: previewAspect(inventoryRegionMetadata.value, 6, 10), text: metadataText(inventoryRegionMetadata.value) },
  { type: 'atlas', label: '海图区 3×3', pickLabel: '框选海图区', columns: 3, rows: 3, metadata: atlasRegionMetadata.value, state: configurationStates.value.atlas, preview: previews.value.atlas, aspect: previewAspect(atlasRegionMetadata.value, 3, 3), text: metadataText(atlasRegionMetadata.value) }
])
const executionText = computed(() => {
  if (execution.value.status === 'completed') return '海图自动放入和完整终检已完成'
  if (execution.value.status === 'stopped') return `海图自动放入已停止，已完成 ${execution.value.completed || 0}/9 格`
  if (execution.value.error?.code === 'ATLAS_NOT_EMPTY') return `${execution.value.reason}；未发送任何放置点击`
  if (execution.value.status === 'error') return `${execution.value.reason || '海图自动放入失败'}；已完成 ${execution.value.completed || 0}/9 格，可重新同步仓库后继续`
  return `海图自动放入进行中：${execution.value.completed || 0}/9 格${execution.value.currentIndex >= 0 ? `，当前第 ${execution.value.currentIndex + 1} 格` : ''}${execution.value.source?.page ? `，仓库第 ${execution.value.source.page} 页` : ''}`
})
const sourceCellBySlot = computed(() => new Map(currentSourceSlots.value.map(source => [
  `${Number(source.page || 1)}:${source.row}:${source.column}`,
  source.cellIndex
])))
const displayCells = computed(() => currentSolution.value?.cells || Array.from({ length: 9 }, (_, index) => ({ index, mask: 0 })))
const emptyDescription = computed(() => {
  if (!occupiedCount.value) return '识别仓库后将在这里显示方案'
  if (result.value.error === 'INSUFFICIENT_FRAGMENTS') return '可用碎片不足 9 块'
  return '当前库存组合没有可行的连通方案'
})

async function pickRegion(type) {
  try {
    const response = type === 'atlas' ? await store.pickAtlasRegion() : await store.pickInventoryRegion()
    if (response?.success) {
      regionExpanded[type] = false
      ElMessage.success(`${type === 'atlas' ? '海图区' : '碎片仓库'}已保存`)
    } else if (response?.error) ElMessage.error(response.error.message || String(response.error))
  } catch (caught) {
    ElMessage.error(caught?.message || '框选区域失败')
  }
}

async function clearRegion(type) {
  const label = type === 'atlas' ? '海图区' : '碎片仓库'
  try {
    await ElMessageBox.confirm(`确定清空已框选的${label}区域吗？`, '清空确认', {
      type: 'warning',
      confirmButtonText: '清空',
      cancelButtonText: '取消'
    })
  } catch {
    return
  }
  try {
    const response = await store.clearRegion(type)
    if (response?.success) {
      regionExpanded[type] = true
      ElMessage.success(`已清空${label}区域`)
    }
    else if (response?.error) ElMessage.error(response.error.message)
  } catch (caught) {
    ElMessage.error(caught?.message || '清空区域失败，请重试')
  }
}

function toggleRegion(type) {
  regionExpanded[type] = !regionExpanded[type]
}

async function startAnalysis() {
  const response = await store.analyze()
  if (isEmergencyCancellation(response)) return
  if (response?.success && calibrationQueueCount.value) {
    ElMessage.warning(`识别部分完成，${calibrationQueueCount.value} 格需要本机校准`)
  } else if (response?.success && solutionFeedback.value) ElMessage.warning(solutionFeedback.value.title)
  else if (response?.success) {
    const skipped = [response.fragmentProbe]
      .filter(stats => stats?.skipped && stats.reason && stats.reason !== 'SKIPPED_BY_REQUEST')
      .map(stats => `${stats.reason}`)
    if (skipped.length) ElMessage.warning(`词缀识别跳过：${skipped.join('；')}`)
    else ElMessage.success('海图碎片识别完成')
  } else if (response?.error) ElMessage.error(response.error.message)
}

function rotateSlot(slot) {
  if (executing.value || !slot.occupied) return
  const step = slot.type === 'cross' ? 0 : 90
  store.updateSlotOrientation(slot.row, slot.column, slot.orientation - step)
}

async function startAutoPlacement() {
    const response = await store.startAutoPlacement({
      operationDelayMs: settingsStore.operationDelayMs,
      fixedTiming: settingsStore.fixedTiming
    })
  if (response?.configurationRequired) return
  if (!response?.success) ElMessage.error(response?.error?.message || '海图自动放入启动失败')
}

async function stopAutoPlacement() {
  await store.stopAutoPlacement('user')
  ElMessage.info('海图自动放入已停止')
}

async function completeCurrentChart() {
  const response = await store.completeCurrentChart()
  if (isEmergencyCancellation(response)) return
  if (!response?.success) ElMessage.error(response?.error?.message || '完成当前海图失败')
  else {
    const baseText = `已扣除当前海图 9 块碎片，剩余 ${occupiedCount.value} 块已重新计算`
    if (response.borderProbe && !response.borderProbe.skipped) {
      const feedback = formatBorderProbeFeedback(response)
      if (feedback.partial) ElMessage.warning(`${baseText}，${feedback.text}`)
      else ElMessage.success(`${baseText}，${feedback.text}`)
    } else ElMessage.warning(`${baseText}，边缘词缀已清空，请点击“识别边缘词缀”`)
  }
}

function updateSlot(slot, command) {
  if (!store.updateSlot(slot.row, slot.column, command === 'empty' ? null : command)) {
    ElMessage.warning('该碎片类型已由复制文本确认，只能校准或旋转方向')
  }
}

function isSlotLocked(slot) {
  return store.isSlotLocked(slot)
}

function lockButtonTitle(slot) {
  if (resumeIndex.value > 0) return '当前自动放入方案尚未完成，暂不能修改固定锁'
  if (executing.value) return '自动放入执行中，暂不能修改固定锁'
  return isSlotLocked(slot) ? '解除固定锁，恢复参与计算和自动放入' : '固定此格，排除计算和自动放入'
}

function toggleSlotLock(slot) {
  if (!store.toggleSlotLock(slot)) ElMessage.warning(lockButtonTitle(slot))
}

function calibrationLabel(mask) {
  const value = Number(mask) & 15
  if (!value) return '空格'
  const type = typeForMask(value)
  return `${typeOptions.find(option => option.value === type)?.label || type} · 掩码 ${value}`
}

async function removeCalibration(sample) {
  try {
    await store.removeCalibration(sample.id)
    ElMessage.success('校准素材已删除')
  } catch (caught) {
    ElMessage.error(caught?.message || '删除校准素材失败')
  }
}

async function resetCalibration() {
  try {
    await ElMessageBox.confirm('确定重置全部海图本机校准素材吗？', '重置确认', { type: 'warning' })
    await store.resetCalibration()
    ElMessage.success('海图本机校准素材已重置')
  } catch (caught) {
    if (caught !== 'cancel' && caught !== 'close') ElMessage.error(caught?.message || '重置校准素材失败')
  }
}

async function clearAllInventoryPages() {
  const response = await store.clearInventoryPages()
  if (response?.success) ElMessage.success('已清空两页识别结果')
  else if (response?.error) ElMessage.error(response.error.message)
}

async function pickTabPoint(page) {
  try {
    const response = await store.pickInventoryTabPoint(page)
    if (response?.success) ElMessage.success(`第 ${page} 页页签坐标已保存`)
    else if (response?.error) ElMessage.error(response.error.message)
  } catch (caught) {
    ElMessage.error(caught?.message || '页签取点失败')
  }
}

function tabPointText(page) {
  const point = inventoryTabPoints.value?.[page]
  return point ? `${point.x}, ${point.y}` : '未标定'
}

function slotKey(slot) {
  return `${Number(slot.page || selectedInventoryPage.value)}:${slot.row}:${slot.column}`
}

function slotTooltipLines(slot) {
  const lockedText = isSlotLocked(slot) ? ['已固定：不参与库存计算、方案求解和自动放入'] : []
  const calibratedText = slot.calibrated ? [`本机素材已校准 · 相似度 ${(Number(slot.calibrationSimilarity || 0) * 100).toFixed(1)}%`] : []
  if (!slot.occupied) {
    const candidateText = slot.candidate
      ? [`视觉候选 · ${slot.shapeLabel ? `复制形状“${slot.shapeLabel}”未解析` : '复制未获得有效类型'}`, '未确认类型，不参与库存计数和方案求解']
      : []
    return [...candidateText, ...lockedText, ...calibratedText, ...fragmentModTooltipLines(slot.mods)]
  }
  const name = typeOptions.find(option => option.value === slot.type)?.label || slot.type
  const selectedIndex = sourceCellBySlot.value?.get(slotKey(slot))
  const selectedText = selectedIndex !== undefined ? ` · 已拼入海图第 ${selectedIndex + 1} 格` : ''
  return [
    `${name} · 朝向 ${slot.orientation}° · 置信度 ${Math.round(slot.confidence * 100)}%${selectedText}`,
    ...lockedText,
    ...calibratedText,
    ...fragmentModTooltipLines(slot.mods)
  ]
}

function solutionCellSlot(cellIndex) {
  const source = currentSourceSlots.value.find(source => source.cellIndex === cellIndex)
  if (!source) return null
  const page = Number(source.page || 1)
  return inventoryPages.value[page]?.slots?.[Number(source.row) * 6 + Number(source.column)] || null
}

function solutionCellTooltipLines(cell) {
  const slot = cell.mask ? solutionCellSlot(cell.index) : null
  return slot ? fragmentModTooltipLines(slot.mods) : []
}

function edgeModLines(id) {
  if (!edgesRecognized.value) return ['词缀：未识别']
  const edge = edges.value[id]
  if (!edge) return ['词缀：未知']
  if (edge.status === 'matched' && edge.mod) return [...edge.mod.lines]
  const rawLines = Array.isArray(edge.rawTexts)
    ? edge.rawTexts.filter(line => typeof line === 'string' && line.trim())
    : []
  return rawLines.length ? ['词缀：未知', ...rawLines] : ['词缀：未知']
}

const analysisProgressText = computed(() => {
  const progress = analysisProgress.value
  if (!progress?.stage) return ''
  if (progress.stage === 'copy') {
    return progress.index ? `正在复制碎片 ${progress.index}/${progress.total}` : '正在准备复制碎片…'
  }
  return ''
})

const borderProbeProgressText = computed(() => {
  const progress = analysisProgress.value
  if (!probingBorder.value || progress?.stage !== 'border' || !progress.index) return ''
  return `识别边缘词缀 ${progress.index}/${progress.total}`
})

function clearRegionTitle(config) {
  if (executing.value) return '自动放入进行中，暂不能清空'
  if (analyzing.value) return '识别进行中，暂不能清空'
  if (probingBorder.value) return '边缘词缀识别进行中，暂不能清空'
  if (!config.metadata) return '尚未框选区域'
  return '清空已选区域'
}

function exitClasses(id) {
  return {
    'exit-button': true,
    achieved: currentSolution.value?.exits.includes(id),
    configured: edges.value[id]?.status === 'matched'
  }
}

function exitTitle(id) {
  return `${id}：点击修改边缘词缀`
}

const borderModEditingDisabled = computed(() => executing.value || analyzing.value || probingBorder.value || resumeIndex.value > 0)
const borderModDialogTitle = computed(() => activeBorderExitId.value ? `修改边缘词缀（${activeBorderExitId.value}）` : '修改边缘词缀')
const activeBorderEdgeHasContent = computed(() => {
  const edge = edges.value[activeBorderExitId.value]
  return Boolean(edge?.status === 'matched' || edge?.rawTexts?.some(line => String(line).trim()))
})

function openBorderModDialog(id) {
  if (borderModEditingDisabled.value) return
  activeBorderExitId.value = id
  const lines = edges.value[id]?.mod?.lines
  const selected = Array.isArray(lines)
    ? borderModOptions.find(option => JSON.stringify(option.mod.lines) === JSON.stringify(lines))
    : null
  selectedBorderModIndex.value = selected?.index ?? null
  borderModDialogVisible.value = true
}

async function saveBorderMod() {
  const option = borderModOptions.find(item => item.index === selectedBorderModIndex.value)
  if (!option) {
    ElMessage.error('请选择词缀目录中的有效边缘词缀')
    return
  }
  savingBorderMod.value = true
  try {
    const response = await store.updateBorderMod(activeBorderExitId.value, option.mod)
    if (!response?.success) return ElMessage.error(response?.error?.message || '边缘词缀修改失败')
    borderModDialogVisible.value = false
    ElMessage.success(`${activeBorderExitId.value} 边缘词缀已更新`)
  } finally {
    savingBorderMod.value = false
  }
}

async function clearBorderMod() {
  savingBorderMod.value = true
  try {
    const response = await store.updateBorderMod(activeBorderExitId.value, null)
    if (!response?.success) return ElMessage.error(response?.error?.message || '边缘词缀清空失败')
    borderModDialogVisible.value = false
    ElMessage.success(`${activeBorderExitId.value} 边缘词缀已清空`)
  } finally {
    savingBorderMod.value = false
  }
}

const probeBorderBlockedTitle = computed(() => {
  if (executing.value || analyzing.value) return '海图任务进行中，暂不能识别边缘词缀'
  if (resumeIndex.value > 0) return '请先继续完成当前自动放入方案'
  if (!atlasRegionMetadata.value) return '请先框选 3×3 海图区'
  return ''
})

const autoPlaceConfigurationCheck = computed(() => collectPuzzleConfigurationIssues({
  actionId: CONFIGURATION_ACTIONS.autoPlace,
  inventoryRegionMetadata: inventoryRegionMetadata.value,
  atlasRegionMetadata: atlasRegionMetadata.value,
  inventoryTabPoints: inventoryTabPoints.value,
  sourcePages: currentSourceSlots.value.map(slot => slot.page)
}))
const autoPlaceButtonDisabled = computed(() => {
  if (analyzing.value || probingBorder.value || solving.value) return true
  return autoPlaceConfigurationCheck.value.ok ? !canAutoPlace.value : false
})
const autoPlaceButtonTitle = computed(() => autoPlaceConfigurationCheck.value.ok
  ? autoPlaceBlockedReason.value
  : '点击完成当前自动摆放所需配置')

const puzzleFailureAction = computed(() => error.value?.configurationActionId || (
  ['TARGET_MISMATCH', 'FINAL_VERIFICATION_FAILED'].includes(error.value?.code)
    ? CONFIGURATION_ACTIONS.autoPlace
    : CONFIGURATION_ACTIONS.analyze
))
const puzzleCorrectionIssue = computed(() => configurationIssueFromFailure({
  moduleId: CONFIGURATION_MODULES.puzzle,
  actionId: puzzleFailureAction.value,
  failureCode: error.value?.failureCode || error.value?.code,
  configurationIssueId: error.value?.configurationIssueId,
  message: error.value?.message
}))

function openPuzzleCorrection() {
  const actionId = puzzleFailureAction.value
  openConfigurationCorrectionGuide({
    moduleId: CONFIGURATION_MODULES.puzzle,
    actionId,
    title: '重新配置海图识别',
    failure: {
      failureCode: error.value?.failureCode || error.value?.code,
      configurationIssueId: error.value?.configurationIssueId,
      message: error.value?.message
    },
    collect: () => collectPuzzleConfigurationIssues({
      actionId,
      inventoryRegionMetadata: inventoryRegionMetadata.value,
      atlasRegionMetadata: atlasRegionMetadata.value,
      inventoryTabPoints: inventoryTabPoints.value,
      sourcePages: currentSourceSlots.value.map(slot => slot.page)
    })
  })
}

async function handleProbeBorderMods() {
  const response = await store.probeBorderMods()
  if (isEmergencyCancellation(response)) return
  if (response?.success) {
    const feedback = formatBorderProbeFeedback(response)
    if (feedback.partial) ElMessage.warning(feedback.text)
    else ElMessage.success(feedback.text)
  } else if (response?.error) {
    ElMessage.error(response.error.message)
  }
}

function handleAutoProbeChange(value) {
  store.setAutoProbeBorderMods(Boolean(value))
}

let removeExecutionListener = null
onMounted(() => {
  void store.loadConfiguration()
  removeExecutionListener = store.listenExecution(event => {
    if (event?.status === 'error') ElMessage.error(event.error?.message || event.reason || '海图自动放入失败')
    if (event?.status === 'completed') ElMessage.success('海图自动放入完成')
  })
  void store.refreshExecutionStatus()
})
onUnmounted(() => {
  removeExecutionListener?.()
})

const previousSolution = store.previousSolution
const nextSolution = store.nextSolution
</script>

<style scoped lang="less">
.puzzle-page {
  padding: 20px;
  height: 100%;
  overflow: auto;
  box-sizing: border-box;
}
.page-heading,
.card-title,
.solution-card-header,
.solution-pager,
.region-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing-md);
}

.page-heading h2 { margin: 0; }
.legacy-season-tabs { margin-top: 10px; }
.status-alert { margin-top: var(--spacing-md); }
.status-alert--action { display: flex; align-items: center; gap: 10px; }
.status-alert--action :deep(.el-alert) { min-width: 0; flex: 1; }
.auto-blocked-reason { max-width: 260px; color: var(--el-color-warning); line-height: 1.35; }
.region-line { margin: 12px 0; font-size: 13px; color: var(--el-text-color-secondary); }
.region-line span { color: var(--el-color-primary); }
.configuration-grid { margin-top: 14px; }
.configuration-column { display: flex; }
.configuration-card { box-sizing: border-box; width: 100%; min-width: 0; padding: 12px; border: 1px solid var(--el-color-warning-light-5); border-radius: 9px; background: var(--el-bg-color); }
.configuration-card.ready { border-color: var(--el-color-success-light-5); }
.configuration-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.configuration-actions { display: flex; align-items: center; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.configuration-actions > .el-button + .el-button { margin-left: 0; }
.configuration-body { padding-top: 8px; }
.configuration-card small { display: block; overflow: hidden; margin-top: 7px; color: var(--el-text-color-secondary); text-overflow: ellipsis; white-space: nowrap; }
.tab-point-settings { display: flex; flex-wrap: wrap; gap: 8px 16px; margin-top: 10px; }
.tab-point-settings span { display: inline-flex; align-items: center; gap: 6px; color: var(--el-text-color-secondary); font-size: 12px; }
.inventory-card-header { display: grid; gap: 10px; }
.inventory-card-heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.inventory-card-title, .inventory-toolbar-label { display: inline-flex; align-items: center; gap: 5px; }
.inventory-card-title > strong { line-height: 1; }
.inventory-card-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; min-width: 0; }
.inventory-toolbar-group { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 6px 8px; border: 1px solid var(--el-border-color-lighter); border-radius: 6px; }
.inventory-toolbar-label { color: var(--el-text-color-secondary); font-size: 12px; white-space: nowrap; }
.inventory-help-icon { color: var(--el-text-color-secondary); cursor: help; }
.inventory-page-tabs { display: inline-flex; flex: none; flex-direction: row; flex-wrap: nowrap; white-space: nowrap; }
.preview-shell { display: grid; min-height: 236px; padding: 8px; place-items: center; overflow: auto; box-sizing: border-box; border: 1px solid var(--el-border-color); border-radius: 6px; background: var(--surface-2, var(--bg-tertiary)); color: var(--el-text-color-secondary); }
.preview-stage { position: relative; width: min(100%, var(--preview-width)); aspect-ratio: var(--preview-aspect); }
.preview-stage img { display: block; width: 100%; height: 100%; object-fit: contain; }
.preview-empty {
  width: 100%;
  padding: 12px 0;
  :deep(.el-empty__description p) { margin: 0; font-size: 12px; }
}
.preview-grid { position: absolute; inset: 0; pointer-events: none; background-image: linear-gradient(to right, rgba(34,211,238,.75) 1px, transparent 1px), linear-gradient(to bottom, rgba(34,211,238,.75) 1px, transparent 1px); background-size: calc(100% / var(--columns)) calc(100% / var(--rows)); }

.count-strip {
  display: grid;
  grid-template-columns: repeat(6, minmax(100px, 1fr));
  gap: 16px;
  margin: 16px 0;
}

.count-card {
  display: grid;
  grid-template-columns: 32px 1fr auto;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 8px;
  background: var(--el-bg-color);
  color: var(--el-color-success);
}
.count-card span { color: var(--el-text-color-regular); }
.count-card strong { color: var(--el-text-color-primary); font-size: 18px; }
.count-card.total { grid-template-columns: 1fr auto; }
.count-card.total.insufficient {
  border-color: var(--el-color-warning);
  background: var(--el-color-warning-light-9);
  box-shadow: inset 0 0 0 1px var(--el-color-warning-light-5);
}
.count-card.total.insufficient span,
.count-card.total.insufficient strong { color: var(--el-color-warning-dark-2); }

.workspace {
  align-items: stretch;
}
.workspace > .el-col { display: flex; }
.workspace > .el-col > .el-card { width: 100%; flex: 1; }

.inventory-grid {
  --inventory-grid-gap: 4px;
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  justify-content: center;
  gap: var(--inventory-grid-gap);
  width: 100%;
  max-width: 560px;
  margin: 0 auto;
}

.inventory-slot-shell { position: relative; min-width: 0; aspect-ratio: 1; }
.inventory-slot-shell :deep(.el-dropdown) { display: block; width: 100%; height: 100%; }

.inventory-slot {
  position: relative;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  padding: 9px;
  border: 1px solid var(--el-border-color);
  border-radius: 5px;
  background: var(--el-color-success-light-9);
  color: var(--success-color);
  cursor: pointer;
}
.inventory-slot:hover { border-color: var(--el-color-primary); }
.inventory-slot.empty { background: var(--el-fill-color-lighter); color: var(--el-text-color-placeholder); }
.inventory-slot.candidate { border-style: dashed; border-color: var(--el-color-warning); background: var(--surface-2); color: var(--el-color-warning); }
.inventory-slot.locked {
  border-color: var(--el-color-warning);
  filter: saturate(0.45);
  opacity: 0.68;
}
.inventory-slot.locked::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: repeating-linear-gradient(135deg, transparent 0 6px, rgba(230, 162, 60, 0.13) 6px 12px);
  pointer-events: none;
}
.inventory-slot.uncertain {
  border-style: dashed;
  border-color: var(--el-color-warning);
  background: var(--surface-2);
}
.inventory-slot.corrected::after { content: ''; position: absolute; right: 3px; top: 3px; width: 6px; height: 6px; border-radius: 50%; background: var(--el-color-primary); }
.inventory-slot.selected { border-width: 5px; border-color: var(--el-color-primary); }
.inventory-slot.selected.uncertain {
  border-width: 5px;
  border-color: var(--el-color-primary);
  background: var(--surface-2);
}
.empty-mark { font-size: 24px; }
.candidate-mark { font-size: 24px; font-weight: 700; }
.uncertain-mark {
  position: absolute;
  left: 3px;
  bottom: 1px;
  color: var(--el-color-warning);
  font-size: 11px;
  font-weight: 700;
  font-style: normal;
  line-height: 1;
  pointer-events: none;
}
.mod-unknown-mark {
  position: absolute;
  left: 50%;
  top: 2px;
  transform: translateX(-50%);
  padding: 1px 3px;
  border-radius: 3px;
  background: rgba(230, 162, 60, 0.16);
  color: var(--el-color-warning);
  font-size: 10px;
  font-weight: 700;
  font-style: normal;
  line-height: 1.2;
  pointer-events: none;
}
.source-index {
  position: absolute;
  left: 2px;
  top: 2px;
  min-width: 14px;
  padding: 1px 3px;
  border-radius: 3px;
  border: 1px solid rgba(64, 158, 255, 0.65);
  background: rgba(64, 158, 255, 0.12);
  color: var(--el-color-primary);
  font-size: 10px;
  font-weight: 700;
  text-align: center;
  line-height: 1.2;
}
.orientation-badge { position: absolute; right: 2px; bottom: 1px; color: var(--success-color); font-size: 9px; font-style: normal; }
.calibration-mark { position: absolute; right: 23px; top: 2px; color: var(--el-color-success); font-size: 10px; font-style: normal; font-weight: 700; }
.slot-lock-button {
  position: absolute;
  z-index: 3;
  top: 2px;
  right: 2px;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid rgba(144, 147, 153, 0.7);
  border-radius: 4px;
  background: rgba(20, 20, 20, 0.78);
  color: var(--el-text-color-secondary);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity .15s ease, border-color .15s ease, color .15s ease, background-color .15s ease;
}
.inventory-slot-shell:hover .slot-lock-button,
.slot-lock-button:focus-visible,
.slot-lock-button.active { opacity: 1; pointer-events: auto; }
.slot-lock-button:hover { border-color: var(--el-color-warning); color: var(--el-color-warning); }
.slot-lock-button.active { border-color: var(--el-color-warning); background: rgba(230, 162, 60, 0.2); color: var(--el-color-warning); }
.slot-lock-button:disabled { cursor: not-allowed; }
.inventory-slot-shell:hover .slot-lock-button:disabled,
.slot-lock-button:focus-visible:disabled,
.slot-lock-button.active:disabled { opacity: 0.55; }
.calibration-thumbnail { display: block; width: 48px; height: 48px; object-fit: fill; border-radius: 4px; }
.mod-tooltip-line { line-height: 1.5; }
.warning-summary { margin-top: 12px; color: var(--el-color-warning); font-size: 13px; }

.solution-card { position: relative; }
.solution-card-header { align-items: flex-start; }
.solution-actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
.reward-score { display: inline-flex; align-items: center; gap: 4px; }
.reward-help-icon { color: var(--el-text-color-secondary); cursor: help; }
:global(.relative-reward-popper) { max-width: 380px; line-height: 1.6; }
.reward-strategy { width: 160px; }
.effective-reward-strategy { color: var(--el-text-color-secondary); white-space: nowrap; }
.solution-guidance {
  display: grid;
  gap: 10px;
  margin-bottom: 14px;
  padding: 12px;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: var(--surface-2);
}
.exit-controls { display: grid; gap: 10px; }
.exit-title-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.exit-copy strong, .reward-strategy-note strong { color: var(--text-primary); font-size: 13px; }
.exit-help { margin: 4px 0 0; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.5; }
.reward-strategy-note {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border-base);
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}
.reward-strategy-note p { margin: 0; }
.solution-loading-mask {
  position: absolute;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--app-bg, #0E1013) 88%, transparent);
}
.solution-loading-spinner {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: var(--el-color-primary);
  font-size: 14px;
}
.solution-loading-spinner .el-icon { font-size: 42px; }
.solution-feedback { margin-bottom: 14px; }
.solution-shell {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr) 42px;
  grid-template-rows: 30px auto 30px;
  column-gap: 6px;
  row-gap: 8px;
  width: min(100%, 390px);
  margin: 0 auto;
  overflow: visible;
}
.solution-middle {
  display: grid;
  grid-column: 1 / -1;
  grid-row: 2;
  grid-template-columns: 42px minmax(0, 1fr) 42px;
  gap: 6px;
  min-width: 0;
}
.solution-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  grid-template-rows: repeat(3, minmax(0, 1fr));
  min-width: 0;
  overflow: hidden;
  border: 2px solid var(--el-border-color);
}
.solution-cell {
  position: relative;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  aspect-ratio: 1;
  padding: 17%;
  color: var(--el-color-primary);
  border: 1px solid var(--el-border-color);
  background: var(--el-fill-color-light);
}
.solution-cell.placeholder { background: var(--el-fill-color-lighter); }
.solution-cell span { position: absolute; left: 5px; top: 3px; color: var(--el-text-color-secondary); font-size: 11px; }
.horizontal-exits {
  display: grid;
  grid-column: 2;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  min-height: 30px;
  position: relative;
  z-index: 2;
}
.top-exits { grid-row: 1; }
.bottom-exits { grid-row: 3; }
.vertical-exits { display: grid; grid-template-rows: repeat(3, minmax(0, 1fr)); gap: 4px; min-width: 0; }
.exit-button { min-width: 0; min-height: 30px; border: 1px solid var(--el-border-color); border-radius: 5px; background: var(--el-fill-color-lighter); color: var(--el-text-color-secondary); cursor: pointer; font-size: 11px; line-height: 1; }
.exit-button.achieved { color: var(--el-color-success); border-color: var(--el-color-success); background: var(--el-color-success-light-9); }
.exit-button.configured:not(.achieved) { color: var(--el-color-primary); border-color: var(--el-color-primary-light-5); }
.exit-button:disabled { cursor: not-allowed; opacity: .55; }
.border-mod-select { width: 100%; }
.border-mod-dialog-help { margin: 0; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.6; }
:global(.border-mod-select-popper .el-select-dropdown__item) { height: auto; min-height: 34px; padding-top: 6px; padding-bottom: 6px; line-height: 1.45; }
.border-mod-option { display: grid; white-space: normal; }
.solution-meta { display: flex; justify-content: center; flex-wrap: wrap; gap: 12px; margin: 16px 0 10px; font-size: 13px; }
.solution-pager { justify-content: center; }
.chart-action-stack { display: grid; justify-items: center; gap: 8px; margin-top: 12px; }
.chart-steps { display: flex; justify-content: center; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; color: var(--el-text-color-secondary); }
.chart-complete-row { display: flex; justify-content: center; flex-wrap: wrap; gap: 8px; }
.chart-complete-row > .el-button + .el-button { margin-left: 0; }
.chart-action-options { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 8px 12px; }
.total-note { text-align: center; color: var(--el-text-color-secondary); font-size: 13px; margin-bottom: 0; }

@media (max-width: 1050px) {
  .count-strip { grid-template-columns: repeat(3, 1fr); }
}
@media (max-width: 720px) {
  .page-heading { align-items: flex-start; flex-direction: column; }
  .configuration-heading,
  .solution-card-header { align-items: flex-start; flex-direction: column; }
  .configuration-actions,
  .solution-actions { justify-content: flex-start; }
  .reward-strategy-note { grid-template-columns: 1fr; gap: 4px; }
}
</style>
