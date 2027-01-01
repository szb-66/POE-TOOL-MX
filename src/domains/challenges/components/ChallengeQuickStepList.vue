<template>
  <article
    v-if="steps.length > 0"
    class="quick-card"
    :class="{ 'quick-card--residual': variant === 'residual' }"
  >
    <header class="quick-card__head">
      <div class="quick-card__title-wrap">
        <span
          class="diff-dot"
          :class="variant === 'residual' ? 'diff-dot--3' : 'diff-dot--1'"
          aria-hidden="true"
        />
        <h3 class="quick-card__title">{{ resolvedTitle }}</h3>
        <span class="quick-card__sub">{{ resolvedSubtitle }}</span>
      </div>
    </header>

    <div class="quick-targets">
      <div
        v-for="step in steps"
        :key="step.challengeIndex"
        class="quick-target-group"
      >
        <div class="quick-target-group__head">
          <el-checkbox
            v-if="!hasSubItems(step)"
            size="small"
            :model-value="Boolean(step.completed)"
            @update:model-value="(val) => emit('toggle-challenge', step.challengeIndex, Boolean(val))"
          />
          <span class="quick-target-group__index">#{{ step.challengeIndex }}</span>
          <span class="quick-target-group__name">{{ step.title }}</span>
          <span class="quick-target-group__progress">{{ step.current }}/{{ step.target }}</span>
          <span v-if="synergyLabel(step)" class="quick-target-group__synergy">{{ synergyLabel(step) }}</span>

          <div v-if="headerAction(step.challengeIndex)" class="quick-target-group__actions">
            <el-button
              size="small"
              plain
              class="market-trigger-btn"
              :loading="isQueryLoading(headerAction(step.challengeIndex).queryKey)"
              @click="triggerAction(headerAction(step.challengeIndex))"
            >
              {{ headerAction(step.challengeIndex).label }}
            </el-button>
          </div>
        </div>

        <ChallengeMarketResultPanel
          v-if="headerAction(step.challengeIndex) && store.isMarketPanelOpen(headerAction(step.challengeIndex).queryKey)"
          :query-key="headerAction(step.challengeIndex).queryKey"
          :strategy-id="headerAction(step.challengeIndex).strategyId"
          :spec-id="headerAction(step.challengeIndex).specId"
          @open-login="emit('open-login')"
        />

        <p
          v-if="step.description"
          class="quick-target-group__desc"
          :class="{ 'is-indented': !hasSubItems(step) }"
        >
          {{ step.description }}
        </p>

        <p
          v-if="shouldShowHeaderTip(step)"
          class="quick-target-group__tip"
          :class="{ 'is-indented': !hasSubItems(step) }"
        >
          <span class="quick-target-group__tip-label">{{ isEn ? 'Tip: ' : '提示：' }}</span>{{ step.tip }}
        </p>

        <div v-if="hasSubItems(step)" class="quick-subitems">
          <div
            v-for="sub in step.subItems"
            :key="sub.id"
            class="quick-subitem-wrap"
          >
            <div
              class="quick-subitem"
              :class="{ 'is-completed': sub.completed }"
            >
              <el-checkbox
                size="small"
                class="quick-subitem__check"
                :model-value="sub.completed"
                @update:model-value="(val) => emit('toggle-sub', step.challengeIndex, sub.id, Boolean(val))"
              />
              <div class="quick-subitem__main">
                <span class="quick-subitem__text">{{ sub.text }}</span>
                <span v-if="sub.tip" class="quick-subitem__tip">{{ sub.tip }}</span>
              </div>
              <span v-if="sub.target > 1" class="quick-subitem__count">
                {{ sub.current }}/{{ sub.target }}
                <em v-if="!sub.completed && sub.current > 0" class="quick-subitem__remain">
                  {{ isEn ? `(${sub.remaining} left)` : `差 ${sub.remaining}` }}
                </em>
              </span>

              <div v-if="!sub.completed && subAction(sub.id)" class="quick-subitem__actions">
                <el-button
                  v-if="!subAction(sub.id).directOnly"
                  size="small"
                  :type="subAction(sub.id).kind === 'strategy' ? 'primary' : ''"
                  plain
                  class="market-trigger-btn"
                  :loading="isQueryLoading(subAction(sub.id).queryKey)"
                  @click="triggerAction(subAction(sub.id))"
                >
                  {{ subAction(sub.id).label }}
                </el-button>
                <el-button
                  v-if="subAction(sub.id).hasDirectUrl"
                  link
                  size="small"
                  class="market-direct-btn"
                  @click="openDirect(subAction(sub.id).specId)"
                >
                  {{ isEn ? 'Trade ↗' : '市集 ↗' }}
                </el-button>
              </div>
            </div>

            <ChallengeMarketResultPanel
              v-if="subAction(sub.id) && store.isMarketPanelOpen(subAction(sub.id).queryKey)"
              :query-key="subAction(sub.id).queryKey"
              :strategy-id="subAction(sub.id).strategyId"
              :spec-id="subAction(sub.id).specId"
              @open-login="emit('open-login')"
            />
          </div>

          <template v-if="optionalSubItemsForStep(step).length > 0">
            <div class="quick-optional-toggle-row">
              <el-button
                link
                size="small"
                class="quick-optional-toggle"
                @click="toggleOptionalSubItems(step.challengeIndex)"
              >
                <el-icon
                  class="quick-optional-toggle__caret"
                  :class="{ 'is-open': isOptionalExpanded(step.challengeIndex) }"
                >
                  <ArrowDown />
                </el-icon>
                <span>{{ optionalToggleLabel(step) }}</span>
              </el-button>
            </div>

            <div
              v-if="isOptionalExpanded(step.challengeIndex)"
              class="quick-optional-list"
            >
              <div
                v-for="sub in optionalSubItemsForStep(step)"
                :key="`opt-${sub.id}`"
                class="quick-subitem-wrap"
              >
                <div
                  class="quick-subitem"
                  :class="{ 'is-completed': sub.completed }"
                >
                  <el-checkbox
                    size="small"
                    class="quick-subitem__check"
                    :model-value="sub.completed"
                    @update:model-value="(val) => handleToggleOptionalSubItem(step.challengeIndex, sub.id, Boolean(val))"
                  />
                  <div class="quick-subitem__main">
                    <span class="quick-subitem__text">{{ sub.text }}</span>
                    <span v-if="sub.tip" class="quick-subitem__tip">{{ sub.tip }}</span>
                  </div>
                  <span v-if="sub.l1Chaos != null" class="quick-subitem__l1">
                    ~{{ formatCompactChaos(sub.l1Chaos) }} C
                  </span>
                  <span v-if="sub.target > 1" class="quick-subitem__count">
                    {{ sub.current }}/{{ sub.target }}
                    <em v-if="!sub.completed && sub.current > 0" class="quick-subitem__remain">
                      {{ isEn ? `(${sub.remaining} left)` : `差 ${sub.remaining}` }}
                    </em>
                  </span>

                  <div v-if="!sub.completed && subAction(sub.id)" class="quick-subitem__actions">
                    <el-button
                      v-if="!subAction(sub.id).directOnly"
                      size="small"
                      :type="subAction(sub.id).kind === 'strategy' ? 'primary' : ''"
                      plain
                      class="market-trigger-btn"
                      :loading="isQueryLoading(subAction(sub.id).queryKey)"
                      @click="triggerAction(subAction(sub.id))"
                    >
                      {{ subAction(sub.id).label }}
                    </el-button>
                    <el-button
                      v-if="subAction(sub.id).hasDirectUrl"
                      link
                      size="small"
                      class="market-direct-btn"
                      @click="openDirect(subAction(sub.id).specId)"
                    >
                      {{ isEn ? 'Trade ↗' : '市集 ↗' }}
                    </el-button>
                  </div>
                </div>

                <ChallengeMarketResultPanel
                  v-if="subAction(sub.id) && store.isMarketPanelOpen(subAction(sub.id).queryKey)"
                  :query-key="subAction(sub.id).queryKey"
                  :strategy-id="subAction(sub.id).strategyId"
                  :spec-id="subAction(sub.id).specId"
                  @open-login="emit('open-login')"
                />
              </div>
            </div>
          </template>
        </div>
      </div>
    </div>
  </article>
</template>

<script setup>
import { computed, ref } from 'vue'
import { ArrowDown } from '@element-plus/icons-vue'
import { formatCompactChaos } from '../../../../shared/atlasTreeVariantPricing.js'
import { resolveExpandableOptionalSubItems } from '../../../../shared/challengePlanner.js'
import { useChallengesStore } from '@/stores/challenges.js'
import { getChallengeHeaderMarketAction, getSubItemMarketAction } from '../marketActions.js'
import ChallengeMarketResultPanel from './ChallengeMarketResultPanel.vue'

const props = defineProps({
  steps: {
    type: Array,
    default: () => []
  },
  scope: {
    type: String,
    default: 'quick'
  },
  variant: {
    type: String,
    default: 'quick'
  },
  title: {
    type: String,
    default: ''
  },
  subtitle: {
    type: String,
    default: ''
  }
})

const emit = defineEmits(['toggle-sub', 'toggle-challenge', 'open-login'])

const store = useChallengesStore()
const isEn = computed(() => store.lang === 'en')
const expandedOptionalByChallenge = ref({})
const sessionToggledOptionalByChallenge = ref({})

const challengeByIndex = computed(() => {
  const map = new Map()
  for (const ch of store.challenges || []) {
    map.set(Number(ch.index), ch)
  }
  return map
})

function isOptionalExpanded(challengeIndex) {
  return Boolean(expandedOptionalByChallenge.value[Number(challengeIndex)])
}

function toggleOptionalSubItems(challengeIndex) {
  const key = Number(challengeIndex)
  const nextOpen = !expandedOptionalByChallenge.value[key]
  expandedOptionalByChallenge.value = {
    ...expandedOptionalByChallenge.value,
    [key]: nextOpen
  }
  if (!nextOpen && sessionToggledOptionalByChallenge.value[key]) {
    const nextSession = { ...sessionToggledOptionalByChallenge.value }
    delete nextSession[key]
    sessionToggledOptionalByChallenge.value = nextSession
  }
}

function handleToggleOptionalSubItem(challengeIndex, subId, nextCompleted) {
  const key = Number(challengeIndex)
  const prevIds = sessionToggledOptionalByChallenge.value[key] || []
  if (!prevIds.includes(subId)) {
    sessionToggledOptionalByChallenge.value = {
      ...sessionToggledOptionalByChallenge.value,
      [key]: [...prevIds, subId]
    }
  }
  emit('toggle-sub', challengeIndex, subId, nextCompleted)
}

function optionalSubItemsForStep(step) {
  const chIdx = Number(step?.challengeIndex)
  const challenge = challengeByIndex.value.get(chIdx)
  if (!challenge) return []
  const keepSubIds = isOptionalExpanded(chIdx)
    ? (sessionToggledOptionalByChallenge.value[chIdx] || [])
    : []
  return resolveExpandableOptionalSubItems({
    challenge,
    target: step,
    currentWave: null,
    allWaves: store.waves,
    subItemPrices: store.subItemL1Prices,
    rules: store.rules,
    keepSubIds,
    lang: store.lang
  })
}

function optionalToggleLabel(step) {
  const chIdx = Number(step?.challengeIndex)
  if (isOptionalExpanded(chIdx)) {
    return isEn.value ? 'Hide extra options' : '收起其余可选'
  }
  const count = optionalSubItemsForStep(step).filter((s) => !s.completed).length
  return isEn.value
    ? `Show ${count} more options`
    : `展开其余 ${count} 个可选`
}

const resolvedTitle = computed(() => {
  if (props.title) return props.title
  if (props.variant === 'residual') {
    return isEn.value ? 'Remaining Uncovered Challenges' : '未覆盖待收尾挑战'
  }
  return isEn.value ? 'Quick Zero-Respec Tasks' : '随手速通阶段'
})

const resolvedSubtitle = computed(() => {
  if (props.subtitle) return props.subtitle
  if (props.variant === 'residual') {
    return isEn.value
      ? `${props.steps.length} items · Locked waves & Atlas boards unchanged`
      : `${props.steps.length} 项 · 不改动已锁定波次与天赋盘`
  }
  return isEn.value
    ? `${props.steps.length} items · No Atlas respec`
    : `${props.steps.length} 项 · 无需改异界盘`
})

function headerAction(challengeIndex) {
  return getChallengeHeaderMarketAction(challengeIndex, { scope: props.scope, isEn: isEn.value })
}

function subAction(subId) {
  return getSubItemMarketAction(subId, { scope: props.scope, isEn: isEn.value })
}

function isQueryLoading(queryKey) {
  return store.getMarketEntry(queryKey)?.status === 'loading'
}

function triggerAction(action) {
  if (!action) return
  void store.runMarketQuery({
    strategyId: action.strategyId,
    specId: action.specId,
    queryKey: action.queryKey
  })
}

function openDirect(specId) {
  void store.openDirectTrade({ specId })
}

function hasSubItems(step) {
  return Array.isArray(step?.subItems) && step.subItems.length > 0
}

function hasSubTips(step) {
  return hasSubItems(step) && step.subItems.some((sub) => Boolean(sub?.tip))
}

function shouldShowHeaderTip(step) {
  if (!step?.tip || step.tip === step.description) return false
  return !hasSubTips(step)
}

function synergyLabel(step) {
  const first = step.synergyLinks?.[0]
  if (!first) return ''
  return isEn.value
    ? `Feeds #${first.targetIndex}`
    : `同步推进 #${first.targetIndex}`
}
</script>

<style scoped lang="less">
.quick-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);
  border-radius: var(--border-radius-md);

  &--residual {
    border-left: 3px solid var(--brand-color);
  }
}

.quick-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.quick-card__title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.diff-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;

  &--1 {
    background: var(--success-color);
  }

  &--3 {
    background: var(--brand-color);
  }
}

.quick-card__title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
}

.quick-card__sub {
  font-size: 12px;
  color: var(--text-secondary);
}

.quick-targets {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--border-radius-sm);
  background: var(--surface-2, var(--el-fill-color-lighter));
}

.quick-target-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border-lighter);

  &:last-child {
    padding-bottom: 0;
    border-bottom: none;
  }
}

.quick-target-group__head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 13px;
}

.quick-target-group__index {
  font-family: var(--font-numeric);
  font-size: 12px;
  color: var(--text-secondary);
}

.quick-target-group__name {
  font-weight: 500;
  color: var(--text-primary);
}

.quick-target-group__progress {
  font-family: var(--font-numeric);
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}

.quick-target-group__synergy {
  font-size: 12px;
  color: var(--brand-color);
}

.quick-target-group__desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
  word-break: break-word;

  &.is-indented {
    padding-left: 20px;
  }

  & + .quick-subitems {
    margin-top: 2px;
  }
}

.quick-target-group__tip {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-regular);
  word-break: break-word;

  &.is-indented {
    padding-left: 20px;
  }

  & + .quick-subitems {
    margin-top: 2px;
  }
}

.quick-target-group__tip-label {
  color: var(--text-secondary);
}

.quick-subitems {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-left: 16px;
}

.quick-subitem {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-regular);

  &.is-completed {
    color: var(--text-secondary);
    text-decoration: line-through;
  }
}

.quick-subitem__check {
  flex: 0 0 auto;
  height: 18px;
}

.quick-subitem__main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.quick-subitem__text {
  color: var(--text-regular);
  word-break: break-word;
}

.quick-subitem__tip {
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-secondary);
  word-break: break-word;
}

.quick-subitem__count {
  flex: 0 0 auto;
  font-family: var(--font-numeric);
  font-size: 12px;
  line-height: 18px;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}

.quick-subitem__remain {
  font-style: normal;
  margin-left: 4px;
  color: var(--brand-color);
}

.quick-target-group__actions {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.quick-subitem-wrap {
  display: flex;
  flex-direction: column;
}

.quick-subitem__l1 {
  flex: 0 0 auto;
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  line-height: 18px;
  color: var(--text-secondary);
}

.quick-optional-toggle-row {
  padding-top: 2px;
}

.quick-optional-toggle {
  padding: 0;
  height: 22px;
  font-size: 11.5px;
  color: var(--text-secondary) !important;
  margin-left: 0 !important;

  &:hover {
    color: var(--text-primary) !important;
  }
}

.quick-optional-toggle__caret {
  margin-right: 4px;
  font-size: 11px;
  transition: transform 0.14s ease;

  &.is-open {
    transform: rotate(180deg);
  }
}

.quick-optional-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-top: 4px;
  border-top: 1px dashed var(--border-lighter);
}

.quick-subitem__actions {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.market-trigger-btn {
  padding: 2px 8px;
  height: 22px;
  font-size: 11.5px;
  margin-left: 0 !important;
}

.market-direct-btn {
  padding: 0 3px;
  height: 22px;
  font-size: 11.5px;
  margin-left: 0 !important;
}
</style>
