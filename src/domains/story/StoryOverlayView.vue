<template>
  <div
    ref="content"
    class="story-overlay"
    :class="{
      'is-slim': state.modules.currentStepOnly && hasContent,
      'is-timer-only': !hasContent && state.timer.enabled
    }"
    :style="overlayRootStyle"
  >
    <div class="overlay-heading">
      <div class="tb-left">
        <div
          class="story-position-grip"
          data-story-interactive="true"
          title="按住拖动剧情浮窗位置"
          @pointerdown="drag.pointerDown"
          @pointermove="drag.pointerMove"
          @pointerup="drag.pointerUp"
          @pointercancel="drag.pointerUp"
        >
          <span></span><span></span><span></span>
        </div>
        <span class="tb-chapter" :title="hasContent ? (state.chapter?.name || '剧情攻略') : '剧情计时'">
          {{ hasContent ? (state.chapter?.name || '剧情攻略') : '剧情计时' }}
        </span>
      </div>

      <div v-if="state.timer.enabled && hasContent" class="tb-timer" title="开荒总计时与本章分段计时">
        <strong class="tb-timer-total">{{ formattedTimer }}</strong>
        <span v-if="compactActText" class="tb-timer-sep" aria-hidden="true"></span>
        <span v-if="compactActText" class="tb-timer-act">{{ compactActText }}</span>
        <span v-if="state.timer.status === 'running'" class="tb-timer-live">计时中</span>
        <span v-else class="tb-timer-state">{{ timerStatusLabel }}</span>
      </div>

      <div v-if="hasContent" class="tb-toggles">
        <button
          v-if="state.modules.story"
          type="button"
          class="poe-toggle"
          :class="{ 'is-on': state.modules.currentStepOnly }"
          data-story-interactive="true"
          :aria-pressed="state.modules.currentStepOnly ? 'true' : 'false'"
          title="切换「只显示当前步骤」超薄横幅模式"
          @click="toggleCurrentStepOnly"
        >
          <span class="poe-orb" aria-hidden="true"></span>
          <span>只显示当前步骤</span>
        </button>
        <button
          v-if="state.modules.skills"
          type="button"
          class="poe-toggle"
          :class="{ 'is-on': foldPurchasedSkills }"
          data-story-interactive="true"
          :aria-pressed="foldPurchasedSkills ? 'true' : 'false'"
          title="切换「收起已购买技能」以控制浮窗高度"
          @click="toggleFoldPurchasedSkills"
        >
          <span class="poe-orb" aria-hidden="true"></span>
          <span>收起已购技能</span>
        </button>
      </div>
    </div>

    <div class="overlay-modules" :class="{ 'has-timer': state.timer.enabled, 'has-content': hasContent }">
      <section v-if="state.timer.enabled && !hasContent" class="timer-section">
        <strong>{{ formattedTimer }}</strong>
        <span v-if="compactActText" class="timer-act">{{ compactActText }}</span>
        <span v-if="state.timer.status !== 'running'" class="timer-state">{{ timerStatusLabel }}</span>
      </section>

      <div v-if="hasContent" ref="body" class="overlay-body" :class="{ single: !showDivider }" :style="bodyStyle">
        <div v-if="state.modules.story && state.current" class="steps" :class="{ 'current-only': state.modules.currentStepOnly }">
          <div v-if="!state.modules.currentStepOnly" class="step neighbor is-prev">
            <span class="direction">上步</span>
            <span v-if="state.previous" class="step-text">
              <em v-if="state.previous.chapterId !== state.current.chapterId">{{ state.previous.chapterName }}</em>
              <template v-if="previousTokens.length">
                <span v-for="(token, idx) in previousTokens" :key="idx" :class="tokenClass(token)">{{ token.label }}</span>
              </template>
              <template v-else>未填写步骤</template>
            </span>
            <span v-else class="boundary">已经是第一步</span>
          </div>
          <div class="step current">
            <span class="direction">当前</span>
            <span class="step-text">
              <template v-if="currentTokens.length">
                <span v-for="(token, idx) in currentTokens" :key="idx" :class="tokenClass(token)">{{ token.label }}</span>
              </template>
              <template v-else>未填写步骤</template>
            </span>
          </div>
          <div v-if="!state.modules.currentStepOnly" class="step neighbor is-next">
            <span class="direction">下步</span>
            <span v-if="state.next" class="step-text">
              <em v-if="state.next.chapterId !== state.current.chapterId">{{ state.next.chapterName }}</em>
              <template v-if="nextTokens.length">
                <span v-for="(token, idx) in nextTokens" :key="idx" :class="tokenClass(token)">{{ token.label }}</span>
              </template>
              <template v-else>未填写步骤</template>
            </span>
            <span v-else class="boundary">已经是最后一步</span>
          </div>
        </div>
        <div v-else-if="state.modules.story" class="empty-state">暂无剧情步骤</div>

        <div v-if="state.modules.skills && skillGroupViews.length" class="skills-section">
          <div
            v-for="group in activeSkillGroups"
            :key="group.id"
            class="skill-group"
            :class="{ 'is-complete': group.allPurchased }"
          >
            <button
              v-if="group.purchasedCount > 0 && foldPurchasedSkills"
              type="button"
              class="group-name group-name-btn"
              data-story-interactive="true"
              :title="group.isExpanded ? '点击收起已购买技能' : `点击临时展开已购买的 ${group.purchasedCount} 个技能`"
              @click="toggleGroupExpanded(group.id)"
            >
              <span class="group-name-text">{{ group.name || '未命名技能组' }}</span>
              <svg v-if="group.allPurchased" class="group-check-icon" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M2.2 6.2 4.8 8.8 9.8 3.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
            <span v-else class="group-name" :title="group.name || '未命名技能组'">{{ group.name || '未命名技能组' }}</span>

            <div class="skill-tags">
              <button
                v-for="skill in group.visibleSkills"
                :key="skill.id"
                type="button"
                class="skill-tag"
                :class="[skill.color, { purchased: skill.purchased }]"
                data-story-interactive="true"
                :aria-pressed="skill.purchased ? 'true' : 'false'"
                :title="skillTagTitle(skill)"
                @click="toggleSkill(group, skill)"
              >
                <svg v-if="skill.purchased" class="skill-check-icon" viewBox="0 0 12 12" aria-hidden="true">
                  <path d="M2.2 6.2 4.8 8.8 9.8 3.4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
                <span class="skill-tag-text">{{ skill.name }}<template v-if="Number.isInteger(skill.requiredLevel)">({{ skill.requiredLevel }})</template></span>
              </button>
              <button
                v-if="foldPurchasedSkills && group.purchasedCount > 0 && !group.isExpanded"
                type="button"
                class="purchased-peek-btn"
                data-story-interactive="true"
                :title="`已购买 ${group.purchasedCount} 个技能，点击临时展开查看或取消`"
                @click="toggleGroupExpanded(group.id)"
              >
                <svg class="skill-check-icon" viewBox="0 0 12 12" aria-hidden="true">
                  <path d="M2.2 6.2 4.8 8.8 9.8 3.4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
                <span>{{ group.purchasedCount }}</span>
              </button>
              <button
                v-else-if="foldPurchasedSkills && group.purchasedCount > 0 && group.isExpanded"
                type="button"
                class="purchased-peek-btn is-expanded"
                data-story-interactive="true"
                title="收起本组已购买技能"
                @click="toggleGroupExpanded(group.id)"
              >收起</button>
            </div>
          </div>

          <div v-if="foldedCompletedGroups.length" class="completed-skill-groups">
            <span class="folded-label">已齐：</span>
            <button
              v-for="group in foldedCompletedGroups"
              :key="group.id"
              type="button"
              class="completed-group-pill"
              data-story-interactive="true"
              :title="`「${group.name || '未命名技能组'}」已全部购买（${group.totalCount}个），点击临时展开查看`"
              @click="toggleGroupExpanded(group.id)"
            >
              <span class="completed-group-name">{{ group.name || '未命名技能组' }}</span>
              <svg class="group-check-icon" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M2.2 6.2 4.8 8.8 9.8 3.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          </div>
        </div>
        <div v-else-if="state.modules.skills" class="skills-section empty-state">本章暂无技能</div>

        <div
          v-if="showDivider"
          class="story-divider-grip"
          :style="dividerStyle"
          title="左右拖动调整剧情与技能区比例"
          @pointerdown="dividerDrag.pointerDown"
          @pointermove="dividerDrag.pointerMove"
          @pointerup="dividerDrag.pointerUp"
          @pointercancel="dividerDrag.pointerUp"
        ></div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { electronApi } from '@/api/electron'
import { createOverlayDrag } from '@/utils/useOverlayDrag'
import { useOverlayFontScale } from '@/composables/useOverlayFontScale'
import { createStoryOverlayGeometryReporter } from './storyOverlayGeometry.js'
import { formatCompactSplitDuration, formatStoryTimerDuration } from '@/utils/storyTimer'
import { STORY_STEP_TOKEN_TYPES, tokenizeStoryStep } from '@/utils/storyStepTokens'
import { normalizePurchasedSkillKey } from '@/utils/storyGuide'
import { resolveStoryTimerColumnWidth } from '../../../shared/overlayFontScale.js'

const props = defineProps({
  previewState: { type: Object, default: null },
  previewExpandedGroupIds: { type: Array, default: () => [] }
})

const content = ref(null)
const body = ref(null)
const dividerRatio = ref(0.58)
const foldPurchasedSkills = ref(true)
const { scaleFactor: fontScaleFactor } = useOverlayFontScale('story', {
  applyToRoot: !props.previewState,
  enabled: !props.previewState,
  onChange: () => { nextTick(scheduleGeometryReport) }
})
const overlayRootStyle = computed(() => ({
  '--story-timer-col-width': `${resolveStoryTimerColumnWidth(fontScaleFactor.value)}px`
}))
const expandedGroupIds = reactive(new Set(Array.isArray(props.previewExpandedGroupIds) ? props.previewExpandedGroupIds : []))
const state = reactive({
  previous: null,
  current: null,
  next: null,
  chapter: null,
  modules: { story: true, skills: true, currentStepOnly: false },
  timer: { enabled: false, status: 'idle', pauseReason: '', elapsedMs: 0, currentAct: 0, currentActElapsedMs: 0, splitsCount: 0 }
})
let lastChapterKey = ''

const hasContent = computed(() => state.modules.story || state.modules.skills)
const showDivider = computed(() => state.modules.story && state.modules.skills)
const formattedTimer = computed(() => formatStoryTimerDuration(state.timer.elapsedMs))
const timerStatusLabel = computed(() => {
  if (state.timer.status === 'running') return '计时中'
  if (state.timer.status === 'paused') {
    return state.timer.pauseReason === 'completed' ? '已完成' : '已暂停'
  }
  return '未开始'
})
const compactActText = computed(() => {
  const act = Number(state.timer.currentAct)
  if (!Number.isInteger(act) || act < 1 || act > 10) return ''
  if (state.timer.elapsedMs <= 0 && state.timer.status === 'idle') return ''
  return `第${act}章 ${formatCompactSplitDuration(state.timer.currentActElapsedMs)}`
})
const previousText = computed(() => state.previous?.text || '')
const currentText = computed(() => state.current?.text || '')
const nextText = computed(() => state.next?.text || '')
const previousTokens = computed(() => tokenizeStoryStep(previousText.value))
const currentTokens = computed(() => tokenizeStoryStep(currentText.value))
const nextTokens = computed(() => tokenizeStoryStep(nextText.value))

const skillGroupViews = computed(() => {
  const groups = state.chapter?.skillGroups
  if (!Array.isArray(groups) || !groups.length) return []
  return groups.map(group => {
    const skills = Array.isArray(group.skills) ? group.skills : []
    const unpurchasedSkills = skills.filter(skill => !skill.purchased)
    const purchasedCount = skills.length - unpurchasedSkills.length
    const allPurchased = skills.length > 0 && unpurchasedSkills.length === 0
    const isExpanded = !foldPurchasedSkills.value || expandedGroupIds.has(group.id)
    return {
      ...group,
      skills,
      totalCount: skills.length,
      purchasedCount,
      allPurchased,
      isExpanded,
      visibleSkills: isExpanded ? skills : unpurchasedSkills
    }
  })
})

const activeSkillGroups = computed(() => skillGroupViews.value.filter(group => !group.allPurchased || group.isExpanded))
const foldedCompletedGroups = computed(() => (
  foldPurchasedSkills.value
    ? skillGroupViews.value.filter(group => group.allPurchased && !group.isExpanded)
    : []
))

const INLINE_TOKEN_TYPES = new Set([
  STORY_STEP_TOKEN_TYPES.emphasis,
  STORY_STEP_TOKEN_TYPES.location,
  STORY_STEP_TOKEN_TYPES.boss,
  STORY_STEP_TOKEN_TYPES.hint
])

function tokenClass(token) {
  if (!token || token.type === STORY_STEP_TOKEN_TYPES.text) return 'step-token-text'
  if (INLINE_TOKEN_TYPES.has(token.type)) {
    return [
      `step-token-${token.type}`,
      token.emphasis && token.type !== STORY_STEP_TOKEN_TYPES.emphasis ? 'is-emphasized' : ''
    ].filter(Boolean)
  }
  return ['step-token-pill', `step-token-${token.type}`, token.emphasis ? 'is-emphasized' : ''].filter(Boolean)
}

const bodyStyle = computed(() => ({
  gridTemplateColumns: showDivider.value ? `${dividerRatio.value}fr ${1 - dividerRatio.value}fr` : '1fr'
}))
const dividerStyle = computed(() => ({ left: `${dividerRatio.value * 100}%` }))
const drag = createOverlayDrag((message) => electronApi.storyOverlay.move(message))
const dividerDrag = createOverlayDrag((message) => electronApi.storyOverlay.moveDivider(message))
let removeStateListener = null
let removeDividerListener = null
let observer = null
let geometryFrame = null
let unmounted = false
const reportGeometry = createStoryOverlayGeometryReporter({
  resize: height => electronApi.storyOverlay.resize(height),
  updateLayout: layout => electronApi.storyOverlay.updateLayout(layout),
  syncInteractiveRects: rects => electronApi.storyOverlay.syncInteractiveRects?.(rects)
})

function toggleCurrentStepOnly() {
  const next = !state.modules.currentStepOnly
  state.modules.currentStepOnly = next
  electronApi.storyOverlay.toggleCurrentStepOnly?.(next)
  nextTick(scheduleGeometryReport)
}

function toggleFoldPurchasedSkills() {
  foldPurchasedSkills.value = !foldPurchasedSkills.value
  if (foldPurchasedSkills.value) expandedGroupIds.clear()
  nextTick(scheduleGeometryReport)
}

function toggleGroupExpanded(groupId) {
  if (expandedGroupIds.has(groupId)) expandedGroupIds.delete(groupId)
  else expandedGroupIds.add(groupId)
  nextTick(scheduleGeometryReport)
}

function pruneExpandedGroups() {
  const groups = state.chapter?.skillGroups
  if (!Array.isArray(groups) || !groups.length) {
    expandedGroupIds.clear()
    return
  }
  const purchasedGroupIds = new Set(
    groups.filter(group => group.skills?.some(skill => skill.purchased)).map(group => group.id)
  )
  for (const id of [...expandedGroupIds]) {
    if (!purchasedGroupIds.has(id)) expandedGroupIds.delete(id)
  }
}

function skillTagTitle(skill) {
  const action = skill?.purchased ? '已购买，点击取消勾选' : '点击标记为已购买'
  const enName = typeof skill?.enName === 'string' ? skill.enName.trim() : ''
  if (enName && enName !== skill?.name) {
    return `${skill.name} · ${enName}（${action}）`
  }
  return action
}

function toggleSkill(group, skill) {
  if (!skill?.id) return
  const nextPurchased = !skill.purchased
  const targetSlug = typeof skill.gemSlug === 'string' ? skill.gemSlug.trim() : ''
  const targetKey = normalizePurchasedSkillKey(skill)
  if ((targetSlug || targetKey) && Array.isArray(state.chapter?.skillGroups)) {
    for (const itemGroup of state.chapter.skillGroups) {
      for (const itemSkill of itemGroup.skills || []) {
        const sameSlug = Boolean(targetSlug && itemSkill.gemSlug && itemSkill.gemSlug === targetSlug)
        const sameKey = Boolean(targetKey && normalizePurchasedSkillKey(itemSkill) === targetKey)
        if (itemSkill.id === skill.id || sameSlug || sameKey) {
          itemSkill.purchased = nextPurchased
        }
      }
    }
  } else {
    skill.purchased = nextPurchased
  }
  if (!nextPurchased) pruneExpandedGroups()
  electronApi.storyOverlay.toggleSkillPurchased?.({
    skillId: skill.id,
    skillName: skill.name,
    ...(targetSlug ? { gemSlug: targetSlug } : {}),
    groupId: group.id,
    chapterIndex: state.chapter?.chapterIndex,
    skillPresetId: state.chapter?.skillPresetId
  })
  nextTick(scheduleGeometryReport)
}

function applyState(snapshot = {}) {
  const nextChapterKey = `${snapshot.chapter?.skillPresetId || ''}:${snapshot.chapter?.chapterIndex ?? snapshot.chapter?.id ?? ''}`
  if (lastChapterKey && nextChapterKey !== lastChapterKey) {
    expandedGroupIds.clear()
  }
  lastChapterKey = nextChapterKey

  state.previous = snapshot.previous || null
  state.current = snapshot.current || null
  state.next = snapshot.next || null
  state.chapter = snapshot.chapter
    ? {
        ...snapshot.chapter,
        skillGroups: Array.isArray(snapshot.chapter.skillGroups)
          ? snapshot.chapter.skillGroups.map(group => ({
              ...group,
              skills: Array.isArray(group.skills)
                ? group.skills.map(skill => ({ ...skill, purchased: Boolean(skill.purchased) }))
                : []
            }))
          : []
      }
    : null
  state.modules = {
    story: snapshot.modules?.story !== false,
    skills: snapshot.modules?.skills !== false,
    currentStepOnly: snapshot.modules?.currentStepOnly === true
  }
  state.timer = {
    enabled: snapshot.timer?.enabled === true,
    status: ['idle', 'running', 'paused'].includes(snapshot.timer?.status) ? snapshot.timer.status : 'idle',
    pauseReason: typeof snapshot.timer?.pauseReason === 'string' ? snapshot.timer.pauseReason : '',
    elapsedMs: Math.max(0, Number(snapshot.timer?.elapsedMs) || 0),
    currentAct: Number.isInteger(Number(snapshot.timer?.currentAct)) ? Number(snapshot.timer.currentAct) : 0,
    currentActElapsedMs: Math.max(0, Number(snapshot.timer?.currentActElapsedMs) || 0),
    splitsCount: Math.max(0, Number(snapshot.timer?.splitsCount) || 0)
  }
  pruneExpandedGroups()
  nextTick(scheduleGeometryReport)
}

if (props.previewState) {
  applyState(props.previewState)
}

watch(() => props.previewState, (next) => {
  if (next) applyState(next)
}, { deep: true })

watch(() => props.previewExpandedGroupIds, (ids) => {
  if (!Array.isArray(ids)) return
  expandedGroupIds.clear()
  for (const id of ids) expandedGroupIds.add(id)
  nextTick(scheduleGeometryReport)
})

function applyDividerRatio(value) {
  const ratio = Number(value)
  if (!Number.isFinite(ratio)) return
  const normalized = Math.max(0.4, Math.min(0.75, ratio))
  if (normalized === dividerRatio.value) return
  dividerRatio.value = normalized
  nextTick(scheduleGeometryReport)
}

function collectInteractiveRects() {
  if (!content.value?.querySelectorAll) return []
  const elements = content.value.querySelectorAll('[data-story-interactive="true"]')
  const rects = []
  const pad = 2
  for (const element of elements) {
    const rect = element.getBoundingClientRect()
    if (!(rect.width > 0 && rect.height > 0)) continue
    rects.push({
      x: Math.max(0, Math.floor(rect.left - pad)),
      y: Math.max(0, Math.floor(rect.top - pad)),
      width: Math.ceil(rect.width + pad * 2),
      height: Math.ceil(rect.height + pad * 2)
    })
  }
  return rects
}

function measureGeometry() {
  if (!content.value) return
  const interactiveRects = collectInteractiveRects()
  const contentRect = content.value.getBoundingClientRect()
  const measuredHeight = Math.ceil(Math.max(contentRect.height || 0, content.value.scrollHeight || 0)) + 2
  if (!body.value) {
    reportGeometry({
      height: measuredHeight,
      layout: { stacked: true, left: 0, top: 0, width: 0, height: 0 },
      interactiveRects
    })
    return
  }
  const bodyRect = body.value.getBoundingClientRect()
  const columns = getComputedStyle(body.value).gridTemplateColumns.trim().split(/\s+/)
  reportGeometry({
    height: measuredHeight,
    layout: {
      stacked: !showDivider.value || columns.length < 2,
      left: bodyRect.left - contentRect.left,
      top: bodyRect.top - contentRect.top,
      width: bodyRect.width,
      height: bodyRect.height
    },
    interactiveRects
  })
}

function scheduleGeometryReport() {
  if (typeof requestAnimationFrame !== 'function') return
  if (geometryFrame != null) return
  geometryFrame = requestAnimationFrame(() => {
    geometryFrame = null
    measureGeometry()
  })
}

onMounted(async () => {
  unmounted = false
  if (!props.previewState) {
    removeStateListener = electronApi.storyOverlay.onState(applyState)
    removeDividerListener = electronApi.storyOverlay.onDividerRatio(applyDividerRatio)
    const [initialState, initialDividerRatio] = await Promise.all([
      electronApi.storyOverlay.getState?.(),
      electronApi.storyOverlay.getDividerRatio?.()
    ])
    if (unmounted) return
    applyDividerRatio(initialDividerRatio)
    if (initialState) applyState(initialState)
  }
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(scheduleGeometryReport)
    if (content.value) observer.observe(content.value)
    if (body.value) observer.observe(body.value)
  }
  nextTick(scheduleGeometryReport)
})

onBeforeUnmount(() => {
  unmounted = true
  removeStateListener?.()
  removeStateListener = null
  removeDividerListener?.()
  removeDividerListener = null
  observer?.disconnect()
  observer = null
  if (geometryFrame != null) cancelAnimationFrame(geometryFrame)
  geometryFrame = null
})
</script>

<style scoped lang="less">
.story-overlay {
  --story-token-emphasis: #ffe8b3;
  --story-token-location: #88c9f2;
  --story-token-boss: #f49f96;
  --story-token-passive-text: #ffe28a;
  --story-token-passive-bg: rgba(196, 146, 24, 0.25);
  --story-token-passive-border: rgba(245, 196, 66, 0.55);
  --story-token-trial-text: #8be4f7;
  --story-token-trial-bg: rgba(14, 148, 210, 0.22);
  --story-token-trial-border: rgba(56, 189, 248, 0.48);
  --story-token-waypoint-text: #bae6fd;
  --story-token-waypoint-bg: rgba(56, 160, 224, 0.16);
  --story-token-waypoint-border: rgba(125, 211, 252, 0.4);
  --story-token-action-text: #fdba74;
  --story-token-action-bg: rgba(214, 84, 18, 0.22);
  --story-token-action-border: rgba(251, 146, 60, 0.48);
  --story-token-warning-text: #fda4af;
  --story-token-warning-bg: rgba(225, 29, 72, 0.24);
  --story-token-warning-border: rgba(251, 113, 133, 0.56);
  --story-token-hint: #9f927f;
  --story-neighbor-text: #b4aa9b;
  --story-neighbor-bg: rgba(20, 18, 16, 0.72);
  --story-section-divider: rgba(132, 96, 55, 0.45);
  --story-group-name: #9f927f;
  --story-done-text: #95d5a2;
  --story-done-bg: rgba(54, 118, 68, 0.22);
  --story-done-border: rgba(114, 188, 130, 0.5);

  position: relative;
  width: 100%;
  box-sizing: border-box;
  color: #e6d8bc;
  background: rgba(9, 9, 10, 0.94);
  border: 1px solid #846037;
  border-radius: 0;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.85), inset 0 0 0 1px rgba(255, 220, 132, 0.08);
  font: var(--overlay-font-size)/1.36 var(--font-ui);
  overflow: hidden;
  user-select: none;
}

:global(html.app-light-theme .story-overlay) {
  --story-token-emphasis: #6e4e16;
  --story-token-location: #1b5e8a;
  --story-token-boss: #a8322d;
  --story-token-passive-text: #7a5208;
  --story-token-passive-bg: rgba(180, 125, 16, 0.12);
  --story-token-passive-border: rgba(180, 125, 16, 0.38);
  --story-token-trial-text: #0e6382;
  --story-token-trial-bg: rgba(14, 132, 168, 0.10);
  --story-token-trial-border: rgba(14, 132, 168, 0.35);
  --story-token-waypoint-text: #1c5f8c;
  --story-token-waypoint-bg: rgba(28, 95, 140, 0.09);
  --story-token-waypoint-border: rgba(28, 95, 140, 0.30);
  --story-token-action-text: #9a4610;
  --story-token-action-bg: rgba(194, 88, 16, 0.10);
  --story-token-action-border: rgba(194, 88, 16, 0.34);
  --story-token-warning-text: #9f2334;
  --story-token-warning-bg: rgba(185, 28, 56, 0.11);
  --story-token-warning-border: rgba(185, 28, 56, 0.38);
  --story-token-hint: #696256;
  --story-neighbor-text: #60594e;
  --story-neighbor-bg: rgba(37, 35, 31, 0.04);
  --story-section-divider: rgba(37, 35, 31, 0.14);
  --story-group-name: #514c43;
  --story-done-text: #2a6337;
  --story-done-bg: rgba(53, 114, 67, 0.10);
  --story-done-border: rgba(53, 114, 67, 0.34);
  background: linear-gradient(145deg, rgba(255, 255, 255, 0.96), rgba(246, 245, 242, 0.98));
  color: #2c261d;
}

.overlay-heading {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 28px;
  padding: 2px 9px;
  background:
    linear-gradient(180deg, rgba(36, 26, 15, 0.72), rgba(14, 11, 8, 0.86)),
    url('../../assets/images/poe-native/story-header-bar.png') center / 100% 100% no-repeat,
    url('../priceCheck/art/group.png') center / 100% 100% no-repeat;
  border-bottom: 1px solid #6b4e2c;
}
.story-overlay.is-slim .overlay-heading { min-height: 25px; padding: 1px 8px; }

.tb-left { display: flex; align-items: center; gap: 7px; min-width: 0; }
.story-position-grip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 4px 6px;
  border: 1px solid rgba(132, 96, 55, 0.58);
  background: rgba(10, 9, 8, 0.86);
  cursor: grab;
  pointer-events: auto;
  touch-action: none;
  user-select: none;
  -webkit-app-region: no-drag;
  transition: filter 0.12s ease;
  &:hover { filter: brightness(1.28); }
  &:active { cursor: grabbing; }
  span {
    display: block;
    width: 3px;
    height: 3px;
    border-radius: 50%;
    background: #e8be74;
    box-shadow: 0 0 3px rgba(255, 214, 128, 0.65);
  }
}
.tb-chapter {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #ffe99e;
  font-size: var(--overlay-font-size);
  font-weight: 700;
  letter-spacing: 0.02em;
  text-shadow: 0 1px 2px #000;
}

.tb-timer {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 1px 9px;
  border: 1px solid rgba(132, 96, 55, 0.48);
  background: rgba(10, 9, 8, 0.82);
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.tb-timer-total { color: #ffdc84; font-size: calc(13px * var(--overlay-font-scale, 1)); font-weight: 700; letter-spacing: 0.03em; text-shadow: 0 1px 2px #000; }
.tb-timer-sep { width: 1px; height: 11px; background: rgba(132, 96, 55, 0.45); }
.tb-timer-act { color: #cbb990; font-size: var(--overlay-font-size-2xs); }
.tb-timer-live {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #8be8b3;
  font-family: var(--font-ui);
  font-size: var(--overlay-font-size-2xs);
  font-weight: 600;
  &::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: #8be8b3; box-shadow: 0 0 5px rgba(139, 232, 179, 0.75); }
}
.tb-timer-state { color: #9f927f; font-family: var(--font-ui); font-size: var(--overlay-font-size-2xs); }

.tb-toggles { display: inline-flex; align-items: center; gap: 6px; flex: none; }
.poe-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 5px;
  border: 0;
  background: transparent;
  color: #bfb5a4;
  font-family: inherit;
  font-size: var(--overlay-font-size-xs);
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  pointer-events: auto;
  transition: color 0.12s ease, filter 0.12s ease;
  &:hover { color: #ffe99e; filter: brightness(1.18); }
  &.is-on { color: #ffdc84; }
}
.poe-orb {
  width: 13px;
  height: 13px;
  flex: none;
  border-radius: 50%;
  background: url('../priceCheck/art/empty.png') center / contain no-repeat;
}
.poe-toggle.is-on .poe-orb { background-image: url('../priceCheck/art/check.png'); }

.overlay-modules { min-width: 0; }
.timer-section {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 6px 10px;
  box-sizing: border-box;
  text-align: center;
}
.timer-section strong {
  font-family: var(--font-numeric);
  font-size: calc(20px * var(--overlay-font-scale));
  line-height: 1.15;
  color: #ffdc84;
  text-shadow: 0 1px 2px #000;
  white-space: nowrap;
}
.timer-act { font-family: var(--font-numeric); font-size: var(--overlay-font-size-2xs); line-height: 1.25; color: #cbb990; white-space: nowrap; }
.timer-state { font-size: var(--overlay-font-size-2xs); color: var(--story-neighbor-text); }

.overlay-body { position: relative; display: grid; gap: 0; align-items: stretch; }
.story-divider-grip {
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 3;
  width: 14px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: ew-resize;
  touch-action: none;
  user-select: none;
  -webkit-app-region: no-drag;
  &::before { content: ''; width: 1px; height: 100%; background: linear-gradient(180deg, rgba(132, 96, 55, 0.2), #846037 18%, #846037 82%, rgba(132, 96, 55, 0.2)); }
  &::after { content: ''; position: absolute; width: 3px; height: 18px; background: #b78d4b; box-shadow: 0 0 4px rgba(0, 0, 0, 0.9); }
}
.story-overlay.is-slim .story-divider-grip::after { height: 12px; }

.steps { display: flex; min-width: 0; flex-direction: column; justify-content: center; gap: 3px; padding: 6px 9px 6px 8px; }
.story-overlay.is-slim .steps { padding: 4px 8px; }
.step {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr);
  gap: 6px;
  align-items: baseline;
  padding: 2px 6px;
  line-height: 1.36;
}
.step.neighbor {
  font-size: var(--overlay-font-size-xs);
  color: var(--story-neighbor-text);
  background: var(--story-neighbor-bg);
  border: 1px solid rgba(81, 64, 44, 0.3);
}
.step.neighbor.is-prev { opacity: 0.78; }
.step.current {
  padding: 4px 7px;
  font-size: var(--overlay-font-size);
  font-weight: 500;
  line-height: 1.38;
  color: #f3e8d2;
  background:
    linear-gradient(90deg, rgba(124, 90, 36, 0.5), rgba(22, 19, 15, 0.85)),
    url('../priceCheck/art/row.png') center / 100% 100% no-repeat;
  border: 1px solid #a67e41;
  box-shadow: inset 2px 0 0 #ffdc84;
}
.direction {
  display: inline-block;
  text-align: center;
  padding: 0 3px;
  font-size: var(--overlay-font-size-2xs);
  font-weight: 700;
  line-height: 1.35;
  white-space: nowrap;
}
.step.current .direction { color: #1f1305; background: linear-gradient(180deg, #ffe294, #c59242); border: 1px solid #ffebb3; }
.step.neighbor .direction { color: #d6bc88; border: 1px solid rgba(132, 96, 55, 0.48); background: rgba(34, 26, 17, 0.75); }
.step-text { min-width: 0; white-space: pre-wrap; word-break: break-word; }
.step.neighbor .step-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.step-text em { display: inline-block; margin-right: 4px; padding: 0 4px; font-style: normal; font-size: 0.82em; border: 1px solid rgba(132, 96, 55, 0.48); background: rgba(48, 34, 18, 0.65); color: #ffe294; }

.step-token-emphasis { color: var(--story-token-emphasis); font-weight: 700; }
.step-token-location { color: var(--story-token-location); font-weight: 600; }
.step-token-boss { color: var(--story-token-boss); font-weight: 700; }
.step-token-location.is-emphasized, .step-token-boss.is-emphasized { font-weight: 700; }
.step-token-pill { display: inline-block; margin: 0 1px; padding: 0 4px; border: 1px solid transparent; font-size: 0.88em; font-weight: 700; line-height: 1.3; vertical-align: baseline; }
.step-token-passive { color: var(--story-token-passive-text); background: var(--story-token-passive-bg); border-color: var(--story-token-passive-border); }
.step-token-trial { color: var(--story-token-trial-text); background: var(--story-token-trial-bg); border-color: var(--story-token-trial-border); }
.step-token-waypoint { color: var(--story-token-waypoint-text); background: var(--story-token-waypoint-bg); border-color: var(--story-token-waypoint-border); }
.step-token-action { color: var(--story-token-action-text); background: var(--story-token-action-bg); border-color: var(--story-token-action-border); }
.step-token-warning { color: var(--story-token-warning-text); background: var(--story-token-warning-bg); border-color: var(--story-token-warning-border); }
.step-token-hint { color: var(--story-token-hint); font-style: italic; font-weight: 400; }
.step.neighbor .step-token-pill { opacity: 0.88; font-weight: 600; }
.boundary { color: #847a6c; }
.empty-state { padding: 14px 8px; text-align: center; font-size: var(--overlay-font-size-xs); color: #847a6c; }

.skills-section {
  display: flex;
  min-width: 0;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  padding: 6px 8px 6px 9px;
  container-type: inline-size;
}
.story-overlay.is-slim .skills-section { padding: 4px 8px 4px 9px; gap: 2px; }
.skill-group { display: grid; grid-template-columns: minmax(3.8em, 5.2em) minmax(0, 1fr); gap: 3px 5px; align-items: center; }
.group-name { min-width: 0; overflow: hidden; color: var(--story-group-name); font-size: var(--overlay-font-size-2xs); font-weight: 600; line-height: 1.25; text-overflow: ellipsis; white-space: nowrap; }
.group-name-btn { display: inline-flex; align-items: center; gap: 3px; padding: 0; border: 0; background: transparent; text-align: left; cursor: pointer; font-family: inherit; transition: color 0.12s ease; &:hover { color: #ffe99e; } }
.group-name-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.group-check-icon { flex: 0 0 auto; width: 0.92em; height: 0.92em; color: var(--story-done-text); }
.skill-tags { display: flex; min-width: 0; flex-wrap: wrap; gap: 3px; align-items: center; }
.skill-tag {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: 0 1 auto;
  max-width: 100%;
  padding: 1px 5px;
  border: 1px solid;
  border-radius: 0;
  font-family: inherit;
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.3;
  overflow-wrap: anywhere;
  cursor: pointer;
  text-align: left;
  transition: opacity 0.12s ease, filter 0.12s ease;
  &:hover { filter: brightness(1.22); }
}
.skill-tag-text { min-width: 0; }
.skill-check-icon { flex: 0 0 auto; width: 0.92em; height: 0.92em; }
.skill-tag.red { color: #ffb4b4; background: rgba(178, 40, 40, 0.28); border-color: rgba(235, 92, 92, 0.55); }
.skill-tag.green { color: #aef0b5; background: rgba(32, 134, 58, 0.28); border-color: rgba(74, 198, 104, 0.52); }
.skill-tag.blue { color: #add4ff; background: rgba(38, 96, 178, 0.3); border-color: rgba(84, 152, 236, 0.56); }
.skill-tag.white { color: #f4f4f4; background: rgba(190, 194, 204, 0.18); border-color: rgba(230, 234, 242, 0.52); }
.skill-tag.purchased { opacity: 0.58; border-style: dashed; text-decoration: line-through; }
.skill-tag.purchased .skill-tag-text { text-decoration: line-through; }
.skill-tag.purchased:hover { opacity: 0.82; }

:global(html.app-light-theme .story-overlay .skill-tag.red) { color: #9c2b2b; background: rgba(204, 50, 50, 0.10); border-color: rgba(204, 50, 50, 0.35); }
:global(html.app-light-theme .story-overlay .skill-tag.green) { color: #246b37; background: rgba(35, 151, 67, 0.10); border-color: rgba(35, 151, 67, 0.35); }
:global(html.app-light-theme .story-overlay .skill-tag.blue) { color: #1d579e; background: rgba(45, 112, 201, 0.10); border-color: rgba(45, 112, 201, 0.36); }
:global(html.app-light-theme .story-overlay .skill-tag.white) { color: #3a3630; background: rgba(60, 56, 50, 0.08); border-color: rgba(60, 56, 50, 0.34); }

.purchased-peek-btn {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 5px;
  border: 1px dashed var(--story-done-border);
  border-radius: 0;
  background: var(--story-done-bg);
  color: var(--story-done-text);
  font-family: inherit;
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.3;
  cursor: pointer;
  white-space: nowrap;
  &:hover { filter: brightness(1.18); }
  &.is-expanded { color: #cbb990; border-style: solid; border-color: var(--story-section-divider); background: rgba(14, 13, 12, 0.7); }
}

.completed-skill-groups {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding-top: 3px;
  margin-top: 1px;
  border-top: 1px dashed rgba(132, 96, 55, 0.32);
}
.folded-label { font-size: var(--overlay-font-size-2xs); color: #847a6c; }
.completed-group-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 100%;
  padding: 0 6px;
  border: 1px solid var(--story-done-border);
  border-radius: 0;
  background: var(--story-done-bg);
  color: var(--story-done-text);
  font-family: inherit;
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.45;
  cursor: pointer;
  &:hover { filter: brightness(1.18); }
}
.completed-group-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

@container (max-width: 220px) {
  .skill-group { grid-template-columns: minmax(0, 1fr); gap: 2px; }
  .group-name { white-space: normal; }
}
@media (max-width: 440px) {
  .overlay-body { grid-template-columns: 1fr !important; }
  .story-divider-grip { display: none; }
  .skills-section { border-top: 1px solid var(--story-section-divider); }
  .tb-toggles { display: none; }
}
</style>
