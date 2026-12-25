<template>
  <el-card class="solution-card" shadow="never">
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
          <el-select
            v-model="selectedRewardStrategy"
            size="small"
            class="reward-strategy"
            :disabled="executing || analyzing || probingBorder || resumeIndex > 0"
            :title="resumeIndex > 0 ? '请先继续完成当前自动放入方案' : ''"
          >
            <el-option v-for="strategy in VOYAGE_REWARD_MODE_OPTIONS" :key="strategy.id" :value="strategy.id" :label="strategy.label" />
          </el-select>
          <small v-if="rewardStrategy === 'auto' && effectiveRewardStrategyLabel" class="effective-reward-strategy">
            当前自动选择：{{ effectiveRewardStrategyLabel }}
          </small>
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
          <button :disabled="borderModEditingDisabled" :class="exitClasses(id)" :title="exitTitle(id)" @click="$emit('edit-border-mod', id)" @contextmenu.prevent>{{ id }}</button>
        </el-tooltip>
      </div>
      <div class="solution-middle">
        <div class="vertical-exits">
          <el-tooltip v-for="id in westExits" :key="id" placement="left" effect="dark" :show-after="200" :disabled="!edgeModLines(id).length">
            <template #content>
              <div v-for="line in edgeModLines(id)" :key="line" class="mod-tooltip-line">{{ line }}</div>
            </template>
            <button :disabled="borderModEditingDisabled" :class="exitClasses(id)" :title="exitTitle(id)" @click="$emit('edit-border-mod', id)" @contextmenu.prevent>{{ id }}</button>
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
            <button :disabled="borderModEditingDisabled" :class="exitClasses(id)" :title="exitTitle(id)" @click="$emit('edit-border-mod', id)" @contextmenu.prevent>{{ id }}</button>
          </el-tooltip>
        </div>
      </div>
      <div class="horizontal-exits bottom-exits">
        <el-tooltip v-for="id in southExits" :key="id" placement="bottom" effect="dark" :show-after="200" :disabled="!edgeModLines(id).length">
          <template #content>
            <div v-for="line in edgeModLines(id)" :key="line" class="mod-tooltip-line">{{ line }}</div>
          </template>
          <button :disabled="borderModEditingDisabled" :class="exitClasses(id)" :title="exitTitle(id)" @click="$emit('edit-border-mod', id)" @contextmenu.prevent>{{ id }}</button>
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
        <el-button
          type="primary"
          :loading="probingBorder && !borderProbeProgressText"
          :disabled="probingBorder || executing || analyzing || resumeIndex > 0"
          :title="probeBorderBlockedTitle"
          @click="handleProbeBorderMods"
        >
          {{ probingBorder && borderProbeProgressText ? borderProbeProgressText : '识别边缘词缀' }}
        </el-button>
        <el-button v-if="!executing" type="success" :disabled="autoPlaceButtonDisabled" :title="autoPlaceButtonTitle" @click="startAutoPlacement">
          {{ resumeIndex > 0 ? `继续自动放入（第 ${resumeIndex + 1} 格）` : '自动放入' }}
        </el-button>
        <el-button v-else type="danger" @click="stopAutoPlacement">停止自动放入</el-button>
        <el-button type="warning" :disabled="executing || analyzing || probingBorder || solving || !currentSolution" @click="completeCurrentChart">
          当前海图已完成
        </el-button>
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
  </el-card>
</template>

<script setup>
import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import { ElMessage } from 'element-plus'
import { Loading, QuestionFilled } from '@element-plus/icons-vue'
import PuzzleGlyph from '../PuzzleGlyph.vue'
import { VOYAGE_REWARD_MODE_OPTIONS } from '../voyageRewards.js'
import { usePuzzleStore } from '../../../stores/puzzle.js'
import { useSettingsStore } from '../../settings/settingsStore.js'
import { formatBorderProbeFeedback, fragmentModTooltipLines } from '../../../utils/chartModPresentation.js'
import { isEmergencyCancellation } from '../../../utils/emergencyStopResult.js'
import { collectPuzzleConfigurationIssues, CONFIGURATION_ACTIONS } from '@/domains/configurationGuide/configurationIssues.js'

defineProps({
  typeOptions: { type: Array, required: true },
  solutionFeedback: { type: Object, default: null }
})

defineEmits(['edit-border-mod'])

const store = usePuzzleStore()
const settingsStore = useSettingsStore()

const {
  inventoryRegionMetadata,
  atlasRegionMetadata,
  inventoryTabPoints,
  inventoryPages,
  edges,
  edgesRecognized,
  probingBorder,
  autoProbeBorderMods,
  rewardStrategy,
  analysisProgress,
  solutionIndex,
  solving,
  analyzing,
  result,
  counts,
  currentSolution,
  currentSourceSlots,
  executing,
  canAutoPlace,
  autoPlaceBlockedReason,
  resumeIndex
} = storeToRefs(store)

const northExits = ['N0', 'N1', 'N2']
const eastExits = ['E0', 'E1', 'E2']
const southExits = ['S0', 'S1', 'S2']
const westExits = ['W0', 'W1', 'W2']
const relativeRewardHelp = '相对收益是根据已识别词缀的类别、数值、作用范围（自身/相邻/全航行）及边缘增幅，结合当前策略权重计算的启发式比较分。分数越高表示按该权重更优，不代表实际掉落量或通货价格；不同策略权重口径不同，自动模式仍按界面分数直接取最高。'

const loadingVisible = computed(() => solving.value)
const occupiedCount = computed(() => Object.values(counts.value).reduce((sum, count) => sum + count, 0))
const selectedRewardStrategy = computed({
  get: () => rewardStrategy.value,
  set: value => { store.setRewardStrategy(value) }
})
const activeRewardStrategy = computed(() => VOYAGE_REWARD_MODE_OPTIONS.find(strategy => strategy.id === rewardStrategy.value) || VOYAGE_REWARD_MODE_OPTIONS[1])
const effectiveRewardStrategyLabel = computed(() => VOYAGE_REWARD_MODE_OPTIONS.find(strategy => strategy.id === result.value.effectiveStrategy)?.label || '')
const displayCells = computed(() => currentSolution.value?.cells || Array.from({ length: 9 }, (_, index) => ({ index, mask: 0 })))
const emptyDescription = computed(() => {
  if (!occupiedCount.value) return '识别仓库后将在这里显示方案'
  if (result.value.error === 'INSUFFICIENT_FRAGMENTS') return '可用碎片不足 9 块'
  return '当前库存组合没有可行的连通方案'
})

const borderModEditingDisabled = computed(() => executing.value || analyzing.value || probingBorder.value || resumeIndex.value > 0)
const borderProbeProgressText = computed(() => {
  const progress = analysisProgress.value
  if (!probingBorder.value || progress?.stage !== 'border' || !progress.index) return ''
  return `识别边缘词缀 ${progress.index}/${progress.total}`
})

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

function solutionCellSlot(cellIndex) {
  const source = currentSourceSlots.value.find(item => item.cellIndex === cellIndex)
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

async function startAutoPlacement() {
  const response = await store.startAutoPlacement({
    timingMode: settingsStore.timingMode,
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

const previousSolution = store.previousSolution
const nextSolution = store.nextSolution
</script>

<style scoped lang="less">
.card-title,
.solution-card-header,
.solution-pager { display: flex; align-items: center; justify-content: space-between; gap: var(--spacing-md); }
.solution-card { position: relative; }
.solution-card-header { align-items: flex-start; }
.solution-actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
.reward-score { display: inline-flex; align-items: center; gap: 4px; }
.reward-help-icon { color: var(--el-text-color-secondary); cursor: help; }
:global(.relative-reward-popper) { max-width: 380px; line-height: 1.6; }
.reward-strategy { width: 160px; }
.effective-reward-strategy { color: var(--el-text-color-secondary); white-space: nowrap; }
.solution-guidance { display: grid; gap: 10px; margin-bottom: 14px; padding: 12px; border: 1px solid var(--border-base); border-radius: 8px; background: var(--surface-2); }
.exit-controls { display: grid; gap: 10px; }
.exit-title-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.exit-copy strong, .reward-strategy-note strong { color: var(--text-primary); font-size: 13px; }
.exit-help { margin: 4px 0 0; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.5; }
.reward-strategy-note { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px; padding-top: 10px; border-top: 1px solid var(--border-base); color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.6; }
.reward-strategy-note p { margin: 0; }
.solution-loading-mask { position: absolute; inset: 0; z-index: 2000; display: flex; align-items: center; justify-content: center; background: color-mix(in srgb, var(--app-bg, #0E1013) 88%, transparent); }
.solution-loading-spinner { display: flex; flex-direction: column; align-items: center; gap: 8px; color: var(--el-color-primary); font-size: 14px; }
.solution-loading-spinner .el-icon { font-size: 42px; }
.solution-feedback { margin-bottom: 14px; }
.solution-shell { display: grid; grid-template-columns: 42px minmax(0, 1fr) 42px; grid-template-rows: 30px auto 30px; column-gap: 6px; row-gap: 8px; width: min(100%, 390px); margin: 0 auto; overflow: visible; }
.solution-middle { display: grid; grid-column: 1 / -1; grid-row: 2; grid-template-columns: 42px minmax(0, 1fr) 42px; gap: 6px; min-width: 0; }
.solution-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); grid-template-rows: repeat(3, minmax(0, 1fr)); min-width: 0; overflow: hidden; border: 2px solid var(--el-border-color); }
.solution-cell { position: relative; box-sizing: border-box; width: 100%; min-width: 0; aspect-ratio: 1; padding: 17%; color: var(--el-color-primary); border: 1px solid var(--el-border-color); background: var(--el-fill-color-light); }
.solution-cell.placeholder { background: var(--el-fill-color-lighter); }
.solution-cell span { position: absolute; left: 5px; top: 3px; color: var(--el-text-color-secondary); font-size: 11px; }
.horizontal-exits { display: grid; grid-column: 2; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; min-height: 30px; position: relative; z-index: 2; }
.top-exits { grid-row: 1; }
.bottom-exits { grid-row: 3; }
.vertical-exits { display: grid; grid-template-rows: repeat(3, minmax(0, 1fr)); gap: 4px; min-width: 0; }
.exit-button { min-width: 0; min-height: 30px; border: 1px solid var(--el-border-color); border-radius: 5px; background: var(--el-fill-color-lighter); color: var(--el-text-color-secondary); cursor: pointer; font-size: 11px; line-height: 1; }
.exit-button.achieved { color: var(--el-color-success); border-color: var(--el-color-success); background: var(--el-color-success-light-9); }
.exit-button.configured:not(.achieved) { color: var(--el-color-primary); border-color: var(--el-color-primary-light-5); }
.exit-button:disabled { cursor: not-allowed; opacity: .55; }
.solution-meta { display: flex; justify-content: center; flex-wrap: wrap; gap: 12px; margin: 16px 0 10px; font-size: 13px; }
.solution-pager { justify-content: center; }
.chart-action-stack { display: grid; justify-items: center; gap: 8px; margin-top: 12px; }
.chart-steps { display: flex; justify-content: center; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; color: var(--el-text-color-secondary); }
.chart-complete-row { display: flex; justify-content: center; flex-wrap: wrap; gap: 8px; }
.chart-complete-row > .el-button + .el-button { margin-left: 0; }
.chart-action-options { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 8px 12px; }
.auto-blocked-reason { max-width: 260px; color: var(--el-color-warning); line-height: 1.35; }
.total-note { text-align: center; color: var(--el-text-color-secondary); font-size: 13px; margin-bottom: 0; }
.mod-tooltip-line { line-height: 1.5; }

@media (max-width: 720px) {
  .solution-card-header { align-items: flex-start; flex-direction: column; }
  .solution-actions { justify-content: flex-start; }
  .reward-strategy-note { grid-template-columns: 1fr; gap: 4px; }
}
</style>
