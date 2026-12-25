<template>
  <PrimaryPageShell class="story-page" scroll="locked" help-page-id="story">
    <template #toolbar>
      <div class="overlay-toggle">
        <div class="overlay-toggle__controls">
          <el-popover placement="bottom" :width="284" trigger="click">
            <template #reference><el-button size="small">快捷键与外观</el-button></template>
            <div class="overlay-options">
              <label>上一步 <KeyCaptureInput :model-value="settings.globalShortcuts.storyPrevious" @change="saveShortcut('storyPrevious', $event)" /></label>
              <label>下一步 <KeyCaptureInput :model-value="settings.globalShortcuts.storyNext" @change="saveShortcut('storyNext', $event)" /></label>
              <label>浮窗宽度 <el-input-number size="small" :model-value="settings.storyOverlayWidth" :min="320" :max="1200" :step="20" controls-position="right" @change="settings.updateStoryOverlayWidth" /></label>
              <label>透明度 <el-input-number size="small" :model-value="settings.storyOverlayOpacity" :min="0" :max="100" :step="5" controls-position="right" @change="settings.updateStoryOverlayOpacity" />%</label>
              <label class="overlay-font-scale-option">
                浮窗字号
                <el-select
                  size="small"
                  :model-value="storyFontScaleValue"
                  @change="handleStoryFontScaleChange"
                >
                  <el-option :label="`跟随全局 (${settings.overlayFontScale}%)`" value="global" />
                  <el-option
                    v-for="preset in OVERLAY_FONT_SCALE_PRESETS"
                    :key="preset.value"
                    :label="`${preset.label} (${preset.shortLabel})`"
                    :value="preset.value"
                  />
                </el-select>
              </label>
            </div>
          </el-popover>
        </div>
        <el-button-group size="small" class="story-jumps">
          <el-button @click="routePanel.scrollIntoView()">路线</el-button>
          <el-button @click="timerPanel.$el.scrollIntoView()">计时</el-button>
          <el-button @click="skillsPanel.$el.scrollIntoView()">技能</el-button>
        </el-button-group>
        <div class="overlay-toggle__switch">
          <span class="overlay-toggle__switch-label">游戏浮窗</span>
          <el-switch size="small" :model-value="story.overlayVisible" :disabled="!story.overlayVisible && (!story.hasOverlayModule || !canUseGameInput('story'))" active-text="显示" inactive-text="隐藏" @change="toggleOverlay" />
        </div>
      </div>
    </template>

    <el-alert v-if="skillLocalization.error.value" :title="skillLocalization.error.value" type="warning" :closable="false" />
    <el-row class="story-workspace app-grid" :gutter="16">
      <el-col :xs="24" :lg="16" class="story-left-column"><el-card class="story-guide-panel" shadow="never">
        <div ref="routePanel" class="module-title-row story-module-title">
          <strong>剧情路线</strong>
          <div class="module-switches">
            <el-button
              v-if="showClientLogHint"
              size="small"
              text
              type="warning"
              class="client-log-hint-btn"
              title="点击定位或选择游戏 Client.txt 以启用进图自动跳步与自动计时"
              @click="handleConnectClientLog"
            >未连接日志</el-button>
            <label class="module-switch" title="开启后剧情浮窗只显示当前步骤，隐藏上一步与下一步">
              只显示当前步骤
              <el-switch :model-value="settings.storyOverlayCurrentStepOnly" @change="settings.updateStoryOverlayCurrentStepOnly" />
            </label>
            <label class="module-switch" title="根据 Client.txt 进图日志顺向自动推进剧情步骤">
              进图自动跳步
              <el-switch :model-value="settings.storyAutoAdvanceEnabled" @change="toggleAutoAdvance" />
            </label>
            <label class="module-switch">浮窗显示 <el-switch :model-value="settings.storyOverlayStoryEnabled" @change="setOverlayModule('story', $event)" /></label>
          </div>
        </div>
        <div class="story-guide-layout">
          <aside class="chapter-directory">
            <PresetBar
              class="chapter-preset-bar"
              size="small"
              compact
              :model-value="story.currentStoryPresetId"
              :presets="story.storyPresets"
              :can-delete="story.currentStoryPresetId !== 'default'"
              create-title="新建剧情预设"
              rename-title="重命名剧情预设"
              delete-title="删除剧情预设"
              @change="switchPreset('story', $event)"
              @create="createPreset('story')"
              @rename="renamePreset('story')"
              @delete="deletePreset('story')"
            />
            <el-empty v-if="!story.chapters.length" description="还没有章节" :image-size="64" />
            <div v-else class="chapter-list">
              <div
                v-for="(chapter, index) in displayedChapters"
                :key="chapter.id"
                class="chapter-item"
                :class="{
                  active: chapter.id === story.viewedChapterId,
                  progress: chapter.id === story.currentChapterId,
                  dragging: isDragging('chapter', chapter.id)
                }"
                @click="story.selectChapter(chapter.id)"
                @dragover.prevent="previewDrag($event, 'chapter', chapter.id)"
                @drop.prevent="dropDrag('chapter')"
              >
                <span class="drag-handle" draggable="true" title="拖动排序" @dragstart.stop="startDrag($event, 'chapter', chapter.id)" @dragend="clearDrag"><el-icon><Rank /></el-icon></span>
                <span class="chapter-order">{{ index + 1 }}</span>
                <span class="chapter-name" :title="chapter.name">{{ chapter.name || '未命名章节' }}</span>
                <span v-if="chapter.id === story.currentChapterId" class="progress-dot" title="当前进度章节"></span>
              </div>
            </div>
            <el-button class="add-chapter-button" :icon="Plus" @click="story.addChapter">添加章节</el-button>
          </aside>

          <section v-if="story.viewedChapter" class="chapter-details">
            <div class="chapter-details-header">
              <el-input v-model="story.viewedChapter.name" maxlength="40" placeholder="章节名称" />
              <el-button type="danger" :icon="Delete" title="删除章节" @click="confirmDeleteChapter(story.viewedChapter)">删除章节</el-button>
            </div>
            <div class="chapter-details-scroll">
              <el-empty v-if="!story.viewedChapter.steps.length" description="添加本章的第一个步骤" :image-size="64" />
              <div v-else class="step-list">
                <div
                  v-for="(step, index) in displayedSteps"
                  :key="step.id"
                  class="step-item"
                  :class="{ active: step.id === story.currentStepId, dragging: isDragging('step', step.id) }"
                  @dragover.prevent="previewDrag($event, 'step', step.id)"
                  @drop.prevent="dropDrag('step')"
                >
                  <div class="step-title">
                    <span class="drag-handle" draggable="true" title="拖动排序" @dragstart.stop="startDrag($event, 'step', step.id)" @dragend="clearDrag"><el-icon><Rank /></el-icon></span>
                    <span class="step-index-label">步骤 {{ index + 1 }}</span>
                    <el-select
                      class="step-area-select"
                      size="small"
                      filterable
                      clearable
                      :filter-method="handleAreaFilter"
                      :model-value="step.areaId || ''"
                      :placeholder="stepAreaPlaceholder(step)"
                      @visible-change="onAreaSelectVisibleChange(step.id, $event)"
                      @change="updateStepArea(step, $event)"
                    >
                      <template v-if="openAreaSelectStepId === step.id">
                        <el-option-group v-for="group in filteredStoryAreaGroups" :key="group.act" :label="group.label">
                          <el-option v-for="area in group.options" :key="area.value" :label="area.label" :value="area.value" />
                        </el-option-group>
                      </template>
                      <el-option
                        v-else-if="selectedAreaOption(step)"
                        :label="selectedAreaOption(step).label"
                        :value="selectedAreaOption(step).value"
                      />
                    </el-select>
                    <el-radio
                      class="progress-selector"
                      :model-value="story.currentStepId"
                      :value="step.id"
                      @change="story.selectStep(story.viewedChapter.id, step.id)"
                    >设为当前</el-radio>
                    <el-button text type="danger" :icon="Delete" @click="story.deleteStep(story.viewedChapter.id, step.id)" />
                  </div>
                  <el-input
                    v-model="step.text"
                    type="textarea"
                    :rows="3"
                    resize="vertical"
                    placeholder="输入这一阶段需要执行的操作"
                    :ref="el => { if (el) stepInputRefs[step.id] = el }"
                  />
                </div>
              </div>
              <div class="add-step-row">
                <el-button type="primary" :icon="Plus" @click="addStepAndFocus">添加步骤</el-button>
              </div>
            </div>
          </section>
          <div v-else class="chapter-details empty-details">
            <el-empty description="添加或选择章节后开始编辑" />
          </div>
        </div>
      </el-card>

      <el-card ref="timerPanel" class="story-timer-panel" shadow="never">
        <template #header>
          <div class="module-title-row">
            <strong>流程计时</strong>
            <label class="module-switch">浮窗显示 <el-switch :model-value="settings.storyTimerOverlayEnabled" @change="setOverlayModule('timer', $event)" /></label>
          </div>
        </template>
        <div class="timer-content">
          <div class="timer-display">
            <span class="timer-value">{{ timer.formattedElapsed }}</span>
            <div class="timer-meta">
              <span class="timer-status">{{ timer.statusLabel }}</span>
              <span v-if="timer.currentAct > 0 && (timer.currentElapsedMs > 0 || timer.status !== 'idle')" class="timer-act-split">
                第{{ timer.currentAct }}章 {{ timer.formattedCurrentActElapsed }}
              </span>
            </div>
          </div>
          <div class="timer-actions">
            <el-button type="primary" :disabled="!(timer.status === 'running' || timer.awaitingForeground) && (!settings.storyTimerOverlayEnabled || !canUseGameInput('story'))" @click="toggleTimer">{{ timer.status === 'running' || timer.awaitingForeground ? '停止' : timer.currentElapsedMs > 0 ? '继续' : '开始' }}</el-button>
            <el-button :disabled="timer.currentElapsedMs <= 0" @click="timer.reset">重置</el-button>
            <el-button @click="historyVisible = true">历史记录</el-button>
          </div>
          <div class="timer-settings">
            <div class="timer-checkboxes">
              <label><el-checkbox :model-value="settings.storyTimerPauseInBackground" @change="settings.updateStoryTimerPauseInBackground">游戏后台停止计时</el-checkbox></label>
              <label title="仅进入第一章绝望岩滩时自动开表，并自动记录第 1~10 章分段用时"><el-checkbox :model-value="settings.storyTimerAutoStartEnabled" @change="toggleAutoTimer">第一章自动开表与分段</el-checkbox></label>
              <label title="第十章击败奇塔弗并进入卡鲁海滩后自动停表并归档记录"><el-checkbox :model-value="settings.storyTimerAutoCompleteEnabled" @change="toggleAutoComplete">通关自动完赛（卡鲁海滩）</el-checkbox></label>
            </div>
            <label class="timer-shortcut">启停快捷键 <KeyCaptureInput :model-value="settings.globalShortcuts.storyTimerToggle" @change="saveShortcut('storyTimerToggle', $event)" /></label>
          </div>
          <el-alert v-if="timer.foregroundWarning && (settings.storyTimerOverlayEnabled || timer.awaitingForeground || timer.status === 'running')" class="timer-warning" :title="timer.foregroundWarning" type="warning" :closable="false" show-icon />
        </div>
      </el-card></el-col>

      <el-col :xs="24" :lg="8"><el-card ref="skillsPanel" class="skills-panel" shadow="never">
          <template #header>
            <div class="preset-panel-header">
              <PresetBar
                size="small"
                compact
                :model-value="story.currentSkillPresetId"
                :presets="story.skillPresets"
                :can-delete="story.currentSkillPresetId !== 'default'"
                create-title="新建技能预设"
                rename-title="重命名技能预设"
                delete-title="删除技能预设"
                @change="switchPreset('skill', $event)"
                @create="createPreset('skill')"
                @rename="renamePreset('skill')"
                @delete="deletePreset('skill')"
              >
                <template #prefix><strong>技能方案</strong></template>
              </PresetBar>
              <div class="panel-header">
                <label class="module-switch">浮窗显示 <el-switch :model-value="settings.storyOverlaySkillsEnabled" @change="setOverlayModule('skills', $event)" /></label>
                <label class="level-toggle">
                  <span>显示最低购买等级</span>
                  <el-switch :model-value="settings.storyShowSkillRequiredLevel" @change="settings.updateStoryShowSkillRequiredLevel" />
                </label>
                <div class="panel-header-actions">
                  <el-button
                    size="small"
                    text
                    class="clear-purchased-button"
                    :disabled="!story.currentSkillPresetPurchasedCount"
                    :title="clearPurchasedTitle"
                    @click="clearPurchasedSkills"
                  >清空已购</el-button>
                  <el-button size="small" :icon="CopyDocument" :disabled="!story.canCopySkillsToNextChapter" @click="copySkillsToNext">复制到下一章</el-button>
                </div>
              </div>
            </div>
          </template>
          <el-empty v-if="!story.viewedChapter" description="请先选择章节" :image-size="72" />
          <div v-else class="skill-groups">
            <el-empty v-if="!story.viewedSkillGroups.length" description="本章未配置技能" :image-size="72" />
            <div
              v-for="group in displayedSkillGroups"
              :key="group.id"
              class="skill-group"
              :class="{ dragging: isDragging('skill-group', group.id) }"
              @dragover.prevent="previewDrag($event, 'skill-group', group.id)"
              @drop.prevent="dropDrag('skill-group')"
            >
              <div class="group-header">
                <span class="drag-handle" draggable="true" title="拖动技能组排序" @dragstart.stop="startDrag($event, 'skill-group', group.id)" @dragend="clearDrag"><el-icon><Rank /></el-icon></span>
                <el-input v-model="group.name" maxlength="30" placeholder="技能组名称" />
                <el-button :icon="Plus" circle @click="story.addSkill(story.viewedChapter.id, group.id)" />
                <el-button :icon="Delete" circle type="danger" @click="confirmDeleteGroup(group)" />
              </div>
              <div v-if="group.skills.length" class="skills-list">
                <div v-for="skill in group.skills" :key="skill.id" class="skill-row">
                  <el-autocomplete
                    class="skill-autocomplete"
                    :model-value="skillDisplayValue(skill)"
                    :fetch-suggestions="fetchSkillSuggestions"
                    :trigger-on-focus="false"
                    clearable
                    placeholder="输入英文或当前汉化技能名称"
                    @input="updateSkillName(skill, $event)"
                    @select="selectSkillSuggestion(skill, $event)"
                  >
                    <template #default="{ item }">
                      <div class="skill-suggestion">
                        <span class="suggestion-name">{{ item.value }}</span>
                        <span class="suggestion-meta">
                          <i class="color-dot" :class="item.color"></i>
                          {{ skillKindLabel(item.kind) }} · {{ skillColorLabel(item.color) }}
                        </span>
                      </div>
                    </template>
                  </el-autocomplete>
                  <el-select v-model="skill.color" class="color-select">
                    <el-option label="红色" value="red" />
                    <el-option label="绿色" value="green" />
                    <el-option label="蓝色" value="blue" />
                    <el-option label="白色" value="white" />
                  </el-select>
                  <el-button text type="danger" :icon="Delete" @click="story.deleteSkill(story.viewedChapter.id, group.id, skill.id)" />
                </div>
              </div>
              <div v-else class="empty-group">暂无技能</div>
            </div>
            <el-button class="add-skill-group-button" :icon="Plus" @click="story.addSkillGroup(story.viewedChapter.id)">技能组</el-button>
          </div>
      </el-card></el-col>
    </el-row>

    <el-dialog class="page-form-dialog" v-model="historyVisible" title="剧情计时历史" width="min(700px, 94vw)">
      <el-empty v-if="!timer.history.length" description="暂无历史记录" :image-size="72" />
      <el-table v-else :data="timer.history" row-key="id" max-height="460">
        <el-table-column type="expand" width="42">
          <template #default="{ row }">
            <div class="history-splits-panel">
              <div v-if="row.splits && row.splits.length" class="history-splits-grid">
                <div v-for="split in row.splits" :key="split.act" class="history-split-item">
                  <span class="split-act">{{ formatActLabel(split.act) }}</span>
                  <span class="split-net" title="单章净用时">{{ formatCompactDuration(split.splitMs) }}</span>
                  <span class="split-cum" title="累计用时">{{ formatDuration(split.cumulativeMs) }}</span>
                </div>
              </div>
              <div v-else class="history-no-splits">无分段记录</div>
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="presetName" label="剧情预设" min-width="170" />
        <el-table-column label="完成时间" min-width="168"><template #default="{ row }">{{ formatCompletedAt(row.completedAt) }}</template></el-table-column>
        <el-table-column label="分段" width="74" align="center">
          <template #default="{ row }">{{ row.splits?.length ? `${row.splits.length}/10` : '—' }}</template>
        </el-table-column>
        <el-table-column label="总用时" width="102"><template #default="{ row }">{{ formatDuration(row.durationMs) }}</template></el-table-column>
        <el-table-column class-name="history-action-column" label="操作" width="88" align="center"><template #default="{ row }"><el-button text type="danger" @click="confirmDeleteHistory(row)">删除</el-button></template></el-table-column>
      </el-table>
    </el-dialog>
  </PrimaryPageShell>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onDeactivated, onMounted, ref, shallowReactive, watch } from 'vue'
import { CopyDocument, Delete, Plus, Rank } from '@element-plus/icons-vue'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import PresetBar from '@/components/common/PresetBar.vue'
import { useStoryStore } from '@/stores/story'
import { useStoryTimerStore } from '@/stores/storyTimer'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import KeyCaptureInput from '@/components/common/KeyCaptureInput.vue'
import { commitGlobalShortcut } from '@/utils/scriptService'
import { formatCompactSplitDuration, formatStoryTimerDuration } from '@/utils/storyTimer'
import { currentServer, canUseGameInput } from '@/utils/serverContext.js'
import { OVERLAY_FONT_SCALE_PRESETS } from '../../../shared/overlayFontScale.js'
import { catalogDisplayText, useLocalizedCatalog } from '@/utils/localizedCatalog.js'
import {
  formatStoryActLabel,
  formatStoryAreaLabel,
  getStoryAreaById,
  getStoryAreaSelectGroups,
  inferActNumberFromChapter,
  inferStoryStepAreaId
} from '../../../shared/storyAreaCatalog.js'
import {
  applySkillCatalogSelection,
  loadSkillCatalog,
  resolveSkillForServer,
  searchSkillCatalog,
  SKILL_COLOR_LABELS,
  SKILL_KIND_LABELS,
  skillSuggestionLabel,
  updateSkillFreeText
} from './skillCatalog'

const story = useStoryStore()
const skillCatalog = shallowReactive({ skills: [] })
const skillLocalization = useLocalizedCatalog(() => skillCatalog.skills.map(skill => skill.name))
let viewUnmounted = false

onMounted(async () => {
  if (story.shouldAutoConnectClientEvents) {
    void story.ensureClientEventsListening()
  } else {
    void story.refreshClientEventsStatus()
  }
  try {
    const loaded = await loadSkillCatalog(currentServer.id)
    if (viewUnmounted) return
    skillCatalog.skills = Array.isArray(loaded?.skills) ? loaded.skills : []
    if (currentServer.id === 'international') void skillLocalization.reload()
  } catch {
    // 技能库动态加载失败时仍允许自由文本输入
  }
})
const timer = useStoryTimerStore()
const settings = useSettingsStore()
const storyFontScaleValue = computed(() => {
  const override = settings.overlayFontScaleOverrides?.story
  return override == null ? 'global' : override
})
function handleStoryFontScaleChange(value) {
  settings.updateOverlayFontScaleOverride('story', value === 'global' ? null : value)
}
let saveTimer = null
const dragPreview = ref(null)
const routePanel = ref(null)
const timerPanel = ref(null)
const skillsPanel = ref(null)
const historyVisible = ref(false)
const stepInputRefs = {}
const openAreaSelectStepId = ref(null)
const areaSearchQuery = ref('')
const allStoryAreaGroups = computed(() => getStoryAreaSelectGroups({ serverId: currentServer.id }))
const filteredStoryAreaGroups = computed(() => {
  const keyword = areaSearchQuery.value.trim().toLowerCase()
  const groups = allStoryAreaGroups.value
  if (!keyword) return groups
  return groups
    .map(group => ({
      ...group,
      options: group.options.filter(opt => opt.searchText.includes(keyword) || opt.label.toLowerCase().includes(keyword))
    }))
    .filter(group => group.options.length > 0)
})
const showClientLogHint = computed(() => story.shouldAutoConnectClientEvents && !story.clientEventsReady)
const displayedChapters = computed(() => orderPreviewItems('chapter', story.chapters))
const displayedSteps = computed(() => orderPreviewItems('step', story.viewedChapter?.steps || []))
const displayedSkillGroups = computed(() => orderPreviewItems('skill-group', story.viewedSkillGroups))
const viewedChapterAct = computed(() => inferActNumberFromChapter(story.viewedChapter?.name, story.viewedChapterIndex))
const clearPurchasedTitle = computed(() => (
  story.currentSkillPresetPurchasedCount > 0
    ? `一键清空当前技能方案的已购买标记（共 ${story.currentSkillPresetPurchasedCount} 项）`
    : '当前技能方案暂无已购买标记'
))

function handleAreaFilter(query) {
  areaSearchQuery.value = String(query || '')
}

function onAreaSelectVisibleChange(stepId, visible) {
  if (visible) {
    openAreaSelectStepId.value = stepId
    areaSearchQuery.value = ''
  } else if (openAreaSelectStepId.value === stepId) {
    openAreaSelectStepId.value = null
    areaSearchQuery.value = ''
  }
}

function selectedAreaOption(step) {
  if (!step?.areaId) return null
  const area = getStoryAreaById(step.areaId)
  if (!area) return null
  return {
    value: area.id,
    label: formatStoryAreaLabel(area, { serverId: currentServer.id })
  }
}

function stepAreaPlaceholder(step) {
  const autoAreaId = inferStoryStepAreaId(step?.text, { act: viewedChapterAct.value })
  const area = autoAreaId ? getStoryAreaById(autoAreaId) : null
  if (!area) return '触发区域（自动识别）'
  const displayName = currentServer.id === 'international' ? `${area.name} / ${area.enName}` : area.name
  return `自动：${displayName}`
}

function updateStepArea(step, areaId) {
  if (!story.viewedChapter || !step) return
  story.setStepAreaId(story.viewedChapter.id, step.id, areaId || '')
}

async function toggleAutoAdvance(enabled) {
  settings.updateStoryAutoAdvanceEnabled(enabled)
  if (enabled) {
    const result = await story.ensureClientEventsListening()
    if (!result.success && result.error) {
      ElMessage.info(`已开启进图自动跳步；${result.error}，手动快捷键仍可正常使用`)
    }
  }
}

async function toggleAutoTimer(enabled) {
  settings.updateStoryTimerAutoStartEnabled(enabled)
  if (enabled && settings.storyTimerOverlayEnabled) {
    const result = await story.ensureClientEventsListening()
    if (!result.success && result.error) {
      ElMessage.info(`已开启日志自动开表；${result.error}`)
    }
  }
}

async function toggleAutoComplete(enabled) {
  settings.updateStoryTimerAutoCompleteEnabled(enabled)
  if (enabled && settings.storyTimerOverlayEnabled) {
    const result = await story.ensureClientEventsListening()
    if (!result.success && result.error) {
      ElMessage.info(`已开启通关自动完赛；${result.error}`)
    }
  }
}

async function handleConnectClientLog() {
  const ensureResult = await story.ensureClientEventsListening()
  if (ensureResult.success) {
    ElMessage.success('已自动连接 Client.txt 日志监听')
    return
  }
  try {
    const status = await story.selectClientLogFile()
    if (status?.logPath) {
      ElMessage.success('已选择并连接 Client.txt 日志监听')
    }
  } catch (error) {
    ElMessage.warning(error?.message || '未能连接 Client.txt，可稍后在系统设置中配置')
  }
}

function fetchSkillSuggestions(query, callback) {
  callback(searchSkillCatalog(skillCatalog.skills, query, 30, skillLocalization.aliases.value))
}

function selectSkillSuggestion(skill, selected) {
  applySkillCatalogSelection(skill, selected)
  story.save()
}

function updateSkillName(skill, value) {
  updateSkillFreeText(skill, value)
}

function skillDisplayValue(skill) {
  const resolved = resolveSkillForServer(skill, currentServer.id, skillLocalization.aliases.value)
  const displayName = resolved.displayName || skill.name
  if (settings.storyShowSkillRequiredLevel && (resolved.gemId || skill.gemId) && Number.isInteger(resolved.requiredLevel ?? skill.requiredLevel)) {
    return skillSuggestionLabel({ ...resolved, displayName })
  }
  return displayName
}

function skillKindLabel(kind) {
  return SKILL_KIND_LABELS[kind] || '技能'
}

function skillColorLabel(color) {
  return SKILL_COLOR_LABELS[color] || color
}

function addStepAndFocus() {
  if (!story.viewedChapter) return
  const step = story.addStep(story.viewedChapter.id)
  if (!step) return
  nextTick(() => stepInputRefs[step.id]?.focus())
}

function prepareDrag(event, id) {
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', id)
}

function dragItems(type) {
  if (type === 'chapter') return story.chapters
  if (type === 'step') return story.viewedChapter?.steps || []
  return story.viewedSkillGroups
}

function orderPreviewItems(type, items) {
  const preview = dragPreview.value
  if (!preview || preview.type !== type) return items
  const itemsById = new Map(items.map(item => [item.id, item]))
  const ordered = preview.ids.map(id => itemsById.get(id)).filter(Boolean)
  const previewIds = new Set(preview.ids)
  return ordered.concat(items.filter(item => !previewIds.has(item.id)))
}

function startDrag(event, type, movedId) {
  const items = dragItems(type)
  if (!items.some(item => item.id === movedId)) return
  dragPreview.value = {
    type,
    movedId,
    chapterId: type === 'chapter' ? null : story.viewedChapter?.id,
    ids: items.map(item => item.id)
  }
  prepareDrag(event, movedId)
}

function isDragging(type, id) {
  return dragPreview.value?.type === type && dragPreview.value.movedId === id
}

function previewDrag(event, type, targetId) {
  const preview = dragPreview.value
  if (!preview || preview.type !== type || preview.movedId === targetId) return
  const target = event.currentTarget
  const bounds = target.getBoundingClientRect()
  const insertAfter = event.clientY >= bounds.top + bounds.height / 2
  const idsWithoutMoved = preview.ids.filter(id => id !== preview.movedId)
  const targetIndex = idsWithoutMoved.indexOf(targetId)
  if (targetIndex < 0) return
  const destinationIndex = targetIndex + (insertAfter ? 1 : 0)
  const nextIds = [...idsWithoutMoved]
  nextIds.splice(destinationIndex, 0, preview.movedId)
  if (nextIds.every((id, index) => id === preview.ids[index])) return
  dragPreview.value = { ...preview, ids: nextIds }
}

function dropDrag(type) {
  const preview = dragPreview.value
  if (!preview || preview.type !== type) return
  const destinationIndex = preview.ids.indexOf(preview.movedId)
  if (destinationIndex < 0) {
    clearDrag()
    return
  }
  if (type === 'chapter') story.reorderChapter(preview.movedId, destinationIndex)
  else if (type === 'step' && preview.chapterId) {
    story.reorderStep(preview.chapterId, preview.movedId, destinationIndex)
  } else if (type === 'skill-group' && preview.chapterId) {
    story.reorderSkillGroup(preview.chapterId, preview.movedId, destinationIndex)
  }
  clearDrag()
}

function clearDrag() {
  dragPreview.value = null
}

function currentPreset(type) {
  return type === 'story' ? story.currentStoryPreset : story.currentSkillPreset
}

async function createPreset(type) {
  try {
    const label = type === 'story' ? '剧情' : '技能'
    const { value } = await ElMessageBox.prompt(`输入${label}预设名称`, `新建${label}预设`, {
      inputPattern: /\S+/,
      inputErrorMessage: '预设名称不能为空'
    })
    let copyCurrent = false
    try {
      await ElMessageBox.confirm('请选择新预设的初始内容', '初始内容', {
        confirmButtonText: '复制当前',
        cancelButtonText: '创建空白',
        distinguishCancelAndClose: true
      })
      copyCurrent = true
    } catch (action) {
      if (action !== 'cancel') return
    }
    const preset = type === 'story'
      ? story.addStoryPreset(value, copyCurrent)
      : story.addSkillPreset(value, copyCurrent)
    ElMessage.success(`已创建“${preset.name}”`)
  } catch {}
}

async function renamePreset(type) {
  const preset = currentPreset(type)
  if (!preset) return
  try {
    const { value } = await ElMessageBox.prompt('输入新的预设名称', '重命名预设', {
      inputValue: preset.name,
      inputPattern: /\S+/,
      inputErrorMessage: '预设名称不能为空'
    })
    if (type === 'story') story.renameStoryPreset(preset.id, value)
    else story.renameSkillPreset(preset.id, value)
  } catch {}
}

async function deletePreset(type) {
  const preset = currentPreset(type)
  if (!preset || preset.id === 'default') return
  try {
    await ElMessageBox.confirm(`删除预设“${preset.name}”？`, '删除预设', { type: 'warning' })
    if (type === 'story') story.deleteStoryPreset(preset.id)
    else story.deleteSkillPreset(preset.id)
  } catch {}
}

function switchPreset(type, id) {
  const switched = type === 'story' ? story.switchStoryPreset(id) : story.switchSkillPreset(id)
  if (switched) ElMessage.success(`已切换到：${currentPreset(type).name}`)
}

async function copySkillsToNext() {
  if (!story.canCopySkillsToNextChapter) return
  const targetGroups = story.currentSkillPreset.chapterSkills[story.viewedChapterIndex + 1]?.skillGroups || []
  try {
    if (targetGroups.length) {
      await ElMessageBox.confirm('下一章已有技能配置，确认完整覆盖？', '复制章节技能', { type: 'warning' })
    }
    story.copyCurrentChapterSkillsToNext()
    ElMessage.success('已复制到下一章')
  } catch {}
}

function clearPurchasedSkills() {
  if (!story.clearCurrentSkillPresetPurchased()) return
  ElMessage.success('已清空当前技能方案的已购买状态')
}

watch([() => story.storyPresets, () => story.skillPresets], () => {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    story.save()
  }, 180)
}, { deep: true })

function flushStorySave() {
  if (saveTimer != null) {
    clearTimeout(saveTimer)
    saveTimer = null
    story.save()
  }
}

onDeactivated(flushStorySave)
onBeforeUnmount(() => {
  viewUnmounted = true
  flushStorySave()
})

async function toggleOverlay(visible) {
  if (visible && !canUseGameInput('story')) return
  try {
    if (visible) await story.showOverlay(settings.storyOverlayWidth, settings.storyOverlayOpacity)
    else await story.hideOverlay()
  } catch (error) {
    ElMessage.error(`剧情浮窗操作失败：${error.message}`)
  }
}

function setOverlayModule(module, enabled) {
  settings.updateStoryOverlayModule(module, enabled)
  if (module === 'timer' && enabled && (settings.storyTimerAutoStartEnabled || settings.storyTimerAutoCompleteEnabled)) {
    void story.ensureClientEventsListening()
  }
  if (!story.hasOverlayModule) ElMessage.info('请至少开启一个浮窗模块')
}

function toggleTimer() {
  if (!(timer.status === 'running' || timer.awaitingForeground) && !canUseGameInput('story')) return
  const result = timer.toggleFromPage(story.currentStoryPreset)
  if (result?.reason === 'game-background') ElMessage.warning('请切换到游戏前台后开始或继续计时')
  if (result?.reason === 'feature-disabled') ElMessage.warning('请先开启计时浮窗模块')
}

function formatDuration(durationMs) {
  return formatStoryTimerDuration(durationMs)
}

function formatCompactDuration(durationMs) {
  return formatCompactSplitDuration(durationMs)
}

function formatActLabel(act) {
  return formatStoryActLabel(act)
}

function formatCompletedAt(timestamp) {
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
}

async function confirmDeleteHistory(record) {
  try {
    await ElMessageBox.confirm(`删除“${record.presetName}”的计时记录？`, '删除历史记录', { type: 'warning' })
    timer.deleteHistory(record.id)
  } catch {}
}

async function saveShortcut(key, value) {
  try {
    await commitGlobalShortcut(key, value)
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function confirmDeleteChapter(chapter) {
  try {
    await ElMessageBox.confirm(`删除“${chapter.name || '未命名章节'}”及其全部步骤？技能预设槽位会保留。`, '删除章节', { type: 'warning' })
    story.deleteChapter(chapter.id)
  } catch {}
}

async function confirmDeleteGroup(group) {
  if (!story.viewedChapter) return
  try {
    await ElMessageBox.confirm(`删除技能组“${group.name || '未命名'}”？`, '删除技能组', { type: 'warning' })
    story.deleteSkillGroup(story.viewedChapter.id, group.id)
  } catch {}
}
</script>

<style scoped lang="less">
.panel-header, .overlay-toggle, .group-header, .skill-row, .step-title, .level-toggle, .preset-bar { display: flex; align-items: center; }
.overlay-toggle { width: 100%; gap: 10px 16px; flex-wrap: wrap; justify-content: space-between; }
.overlay-toggle__controls, .overlay-toggle__switch { display: flex; align-items: center; gap: 10px 14px; flex-wrap: wrap; }
.overlay-toggle label, .overlay-toggle__switch-label { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--text-regular); white-space: nowrap; }
.overlay-options { display: grid; gap: 12px; }
.overlay-options label { display: grid; grid-template-columns: 62px auto 14px; align-items: center; gap: 5px; }
.overlay-options label.overlay-font-scale-option { grid-template-columns: 62px 1fr; }
.overlay-options :deep(.el-input-number) { width: 108px; }
.overlay-options .overlay-font-scale-option :deep(.el-select) { width: 100%; }
.story-jumps { display: none; }
.story-timer-panel :deep(.el-card__header), .skills-panel :deep(.el-card__header) { padding: 10px 12px; }
.story-timer-panel :deep(.el-card__body) { padding: 12px; }

.story-workspace { min-height: 0; flex: 1; align-items: stretch; overflow: hidden; }
.story-workspace > .el-col { display: flex; min-height: 0; }
.story-workspace > .el-col > .el-card { width: 100%; height: 100%; overflow: hidden; }
.story-left-column { flex-direction: column; gap: 16px; }
.story-workspace > .story-left-column > .story-guide-panel { height: auto; flex: 1 1 0; }
.story-workspace > .story-left-column > .story-timer-panel { height: auto; flex: 0 0 auto; }
.story-guide-panel, .skills-panel { display: flex; min-height: 0; flex-direction: column; }
.story-guide-panel :deep(.el-card__header), .skills-panel :deep(.el-card__header) { flex: 0 0 auto; }
.story-guide-panel :deep(.el-card__body), .skills-panel :deep(.el-card__body) { min-height: 0; flex: 1 1 0; }
.story-guide-panel :deep(.el-card__body) { display: flex; flex-direction: column; overflow: hidden; padding: 0; }
.skills-panel :deep(.el-card__body) { overflow-y: auto; padding-bottom: 68px; }
.story-module-title { flex: 0 0 auto; padding: 10px 12px; border-bottom: 1px solid var(--border-base); }
.story-guide-layout { display: grid; height: auto; min-height: 0; flex: 1 1 0; padding: 12px; gap: 12px; box-sizing: border-box; grid-template-columns: 240px minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
.chapter-directory, .chapter-details {
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface-2) 30%, var(--surface-1));
  box-shadow: 0 4px 12px rgba(0, 0, 0, .12), inset 0 1px rgba(255, 255, 255, .025);
}
.chapter-directory { overflow-y: auto; padding: 12px; }
.chapter-details { display: flex; flex-direction: column; }
.chapter-details-header { display: flex; flex: 0 0 auto; align-items: center; gap: 10px; padding: 12px; border-bottom: 1px solid var(--border-base); }
.chapter-details-header :deep(.el-input) { min-width: 0; flex: 1; }
.chapter-details-scroll { min-height: 0; flex: 1; overflow-y: auto; padding: 12px; }
.empty-details { align-items: center; justify-content: center; }
.preset-panel-header { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
.module-title-row, .module-switch, .module-switches { display: flex; align-items: center; }
.module-title-row { justify-content: space-between; gap: 12px; }
.module-switches { gap: 12px; flex-wrap: wrap; justify-content: flex-end; }
.module-switch { gap: 7px; color: var(--text-secondary); font-size: 12px; white-space: nowrap; }
.client-log-hint-btn { padding: 0 4px; font-size: 12px; }
.timer-content { display: grid; grid-template-columns: minmax(150px, .7fr) auto minmax(260px, 1fr); align-items: center; gap: 18px; }
.timer-display { display: flex; flex-direction: column; align-items: center; gap: 3px; }
.timer-value { color: var(--primary-color); font-family: var(--font-numeric); font-size: 28px; font-weight: 700; letter-spacing: 1px; }
.timer-meta { display: flex; align-items: center; gap: 8px; }
.timer-status { color: var(--text-secondary); font-size: 12px; }
.timer-act-split { font-family: var(--font-numeric); font-size: 12px; color: var(--el-color-primary); background: var(--el-color-primary-light-9); padding: 1px 6px; border-radius: 4px; }
.timer-actions { display: flex; gap: 8px; }
.timer-actions :deep(.el-button + .el-button) { margin-left: 0; }
.timer-settings { display: flex; flex-direction: column; gap: 6px; }
.timer-checkboxes { display: flex; flex-wrap: wrap; gap: 4px 14px; }
.timer-shortcut { display: flex; align-items: center; gap: 8px; color: var(--text-secondary); font-size: 12px; }
.timer-warning { grid-column: 1 / -1; }
:deep(.history-action-column .cell) { overflow: visible; }
.history-splits-panel { padding: 10px 18px; background: color-mix(in srgb, var(--surface-2) 35%, transparent); }
.history-splits-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 20px; }
.history-split-item { display: grid; grid-template-columns: 56px 1fr 1fr; align-items: center; gap: 8px; padding: 4px 8px; border-radius: 4px; background: color-mix(in srgb, var(--surface-1) 70%, transparent); font-size: 12px; }
.split-act { font-weight: 600; color: var(--text-primary); }
.split-net { font-family: var(--font-numeric); color: var(--primary-color); text-align: right; }
.split-cum { font-family: var(--font-numeric); color: var(--text-secondary); text-align: right; }
.history-no-splits { color: var(--el-text-color-placeholder); font-size: 12px; text-align: center; padding: 6px 0; }
.preset-bar { gap: 6px; min-width: 0; }
.preset-bar strong { margin-right: auto; white-space: nowrap; }
.preset-bar :deep(.el-select) { min-width: 0; flex: 1; }
.preset-bar :deep(.el-button + .el-button) { margin-left: 0; }
.chapter-preset-bar { margin-bottom: 10px; }
.add-chapter-button { width: 100%; margin-top: 10px; }
.panel-header { justify-content: space-between; flex-wrap: wrap; gap: 4px 10px; }
.panel-header-actions { display: inline-flex; align-items: center; gap: 4px; }
.clear-purchased-button { padding: 0 6px; color: var(--text-secondary); font-size: 12px; }
.clear-purchased-button:not(:disabled):hover { color: var(--text-primary); }
.level-toggle { gap: 7px; color: var(--text-secondary); font-size: 12px; white-space: nowrap; }
.chapter-list, .step-list, .skill-groups, .skills-list { display: flex; flex-direction: column; gap: 10px; }
.add-skill-group-button { width: 100%; }
.chapter-item { display: flex; align-items: center; gap: 5px; padding: 6px; border: 1px solid var(--border-base); border-radius: 6px; cursor: pointer; transition: border-color .15s ease, background-color .15s ease; }
.chapter-item:hover { border-color: var(--control-hover-border); background: var(--surface-hover); }
.step-item.active { border-color: var(--primary-color); background: var(--el-color-primary-light-9); }
.chapter-item.active { border-color: var(--primary-color); background: var(--el-color-primary-light-8); box-shadow: inset 3px 0 0 var(--primary-color); }
.chapter-item.active .chapter-name { font-weight: 700; }
.chapter-item.progress:not(.active) { border-color: var(--el-color-success-light-5); }
.progress-dot { flex: 0 0 8px; width: 8px; height: 8px; border-radius: 50%; background: var(--el-color-success); box-shadow: 0 0 0 3px var(--el-color-success-light-8); }
.chapter-order { flex: 0 0 24px; height: 24px; line-height: 24px; text-align: center; border-radius: 50%; background: var(--el-fill-color-light); }
.chapter-name { flex: 1; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.drag-handle { display: inline-flex; align-items: center; flex: 0 0 auto; color: var(--el-text-color-placeholder); cursor: grab; user-select: none; padding: 3px; }
.drag-handle:active { cursor: grabbing; }
.chapter-item.dragging, .step-item.dragging, .skill-group.dragging { opacity: .45; }
.step-item, .skill-group { border: 1px solid var(--border-base); border-radius: 8px; padding: 12px; }
.skill-group { cursor: pointer; }
.step-item :deep(.el-textarea__inner), .skill-group :deep(.el-input__inner) { cursor: text; }
.step-title { justify-content: space-between; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
.step-index-label { font-weight: 600; white-space: nowrap; }
.step-area-select { width: 176px; flex: 1 1 150px; max-width: 220px; margin-right: auto; }
.progress-selector { flex: 0 0 auto; margin-right: 0; }
.progress-selector :deep(.el-radio__label) { padding-left: 5px; font-size: 12px; }
.group-header { gap: 8px; margin-bottom: 10px; }
.skill-row { gap: 8px; }
.skill-autocomplete { min-width: 0; flex: 1; }
.skill-suggestion { display: flex; align-items: center; justify-content: space-between; gap: 18px; min-width: 280px; }
.suggestion-name { color: var(--text-primary); }
.suggestion-meta { display: flex; align-items: center; flex: 0 0 auto; color: var(--text-secondary); font-size: 12px; }
.color-dot { width: 8px; height: 8px; margin-right: 5px; border-radius: 50%; border: 1px solid rgba(128, 128, 128, .5); }
.color-dot.red { background: #e95a5a; }
.color-dot.green { background: #49b86a; }
.color-dot.blue { background: #4f8fdf; }
.color-dot.white { background: #f5f5f5; }
.color-select { width: 92px; flex: 0 0 92px; }
.empty-group { color: var(--el-text-color-placeholder); font-size: 13px; text-align: center; padding: 8px; }
.add-step-row { margin-top: 10px; }
.add-step-row :deep(.el-button) { width: 100%; }
@media (max-width: 1199px) {
  .story-jumps { display: inline-flex; }
  .chapter-directory { position: sticky; top: 0; max-height: min(64vh, 510px); }
  .story-guide-layout .chapter-directory { overflow-y: auto; }
  .overlay-toggle__controls { gap: 6px; }
  .timer-content { gap: 8px; }

  .story-page :deep(.primary-page__body) { overflow-y: auto; padding-bottom: 76px; }
  .story-workspace { min-height: auto; flex: 0 0 auto; overflow: visible; }
  .story-workspace > .el-col > .el-card { height: auto; overflow: visible; }
  .story-workspace > .story-left-column > .story-guide-panel { height: auto; flex: 0 0 auto; }
  .story-guide-panel :deep(.el-card__body),
  .skills-panel :deep(.el-card__body) { flex: 0 0 auto; overflow: visible; }
  .story-guide-layout { flex: 0 0 auto; grid-template-rows: auto; grid-template-columns: 212px minmax(0, 1fr); }
  .chapter-details-scroll { overflow: visible; }
  .skills-panel { min-height: 0; }
  .timer-content { grid-template-columns: minmax(150px, .7fr) auto minmax(245px, 1fr); }
}
@media (max-width: 720px) {
  .overlay-toggle { justify-content: flex-start; }
  .story-guide-layout { grid-template-columns: 1fr; }
  .chapter-directory { position: static; }
  .timer-content { grid-template-columns: 1fr; }
  .timer-actions { justify-content: center; }
}
</style>
