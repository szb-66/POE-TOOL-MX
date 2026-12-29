<template>
  <section class="progress-panel" aria-label="40 项挑战进度管理">
    <div class="progress-panel__header">
      <el-input
        v-model="searchQuery"
        size="small"
        clearable
        class="progress-panel__search"
        :placeholder="isEn ? 'Search # or challenge...' : '搜索编号、挑战或子项…'"
      >
        <template #prefix><el-icon><Search /></el-icon></template>
      </el-input>

      <div class="progress-panel__filters">
        <label class="progress-panel__toggle">
          <el-switch v-model="onlyIncomplete" size="small" />
          <span>{{ isEn ? 'Incomplete' : '只看未完成' }}</span>
        </label>
        <el-button
          v-if="store.manualOverrideCount > 0"
          link
          size="small"
          type="primary"
          @click="store.resetAllManualOverrides()"
        >
          {{ isEn ? 'Reset manual' : '恢复同步态' }}
        </el-button>
      </div>
    </div>

    <div class="progress-panel__list">
      <div
        v-for="ch in filteredChallenges"
        :key="ch.index"
        class="challenge-row"
        :class="{
          'is-completed': ch.completed,
          'is-expanded': expandedSet.has(ch.index)
        }"
      >
        <div class="challenge-row__main" @click="toggleExpand(ch.index)">
          <el-checkbox
            :model-value="ch.completed"
            @click.stop
            @update:model-value="(val) => store.toggleChallenge(ch.index, Boolean(val))"
          />

          <span class="challenge-row__index">#{{ String(ch.index).padStart(2, '0') }}</span>
          <span class="challenge-row__title">{{ isEn ? ch.titleEn : ch.titleCn }}</span>

          <div class="challenge-row__meta">
            <el-tooltip
              v-if="ch.hasManualOverride"
              :content="isEn ? 'Restore synced status' : '恢复为同步状态'"
              placement="top"
            >
              <el-button
                link
                size="small"
                class="challenge-row__reset"
                :aria-label="`恢复 #${ch.index} 为同步状态`"
                @click.stop="store.resetChallengeOverride(ch.index)"
              >
                <el-icon><RefreshLeft /></el-icon>
              </el-button>
            </el-tooltip>

            <span class="challenge-row__ratio" :class="{ 'is-done': ch.completed }">
              {{ formatChallengeRatio(ch) }}
            </span>

            <el-icon class="challenge-row__chevron" :class="{ 'is-open': expandedSet.has(ch.index) }">
              <ArrowRight />
            </el-icon>
          </div>
        </div>

        <div v-if="expandedSet.has(ch.index)" class="challenge-row__detail">
          <div class="challenge-row__desc-bar">
            <p class="challenge-row__desc">{{ isEn ? ch.descEn : ch.descCn }}</p>
            <div v-if="headerAction(ch.index)" class="challenge-row__market-ops">
              <el-button
                size="small"
                plain
                class="list-market-btn"
                :loading="isQueryLoading(headerAction(ch.index).queryKey)"
                @click="triggerAction(headerAction(ch.index))"
              >
                {{ headerAction(ch.index).label }}
              </el-button>
              <el-button
                v-if="headerAction(ch.index).hasDirectUrl"
                link
                size="small"
                class="list-market-link"
                @click="openDirect(headerAction(ch.index).specId)"
              >
                {{ isEn ? 'Trade ↗' : '市集 ↗' }}
              </el-button>
            </div>
          </div>

          <ChallengeMarketResultPanel
            v-if="headerAction(ch.index) && store.isMarketPanelOpen(headerAction(ch.index).queryKey)"
            :query-key="headerAction(ch.index).queryKey"
            :strategy-id="headerAction(ch.index).strategyId"
            :spec-id="headerAction(ch.index).specId"
            compact
            @open-login="emit('open-login')"
          />

          <ChallengeAtlasProgressPanel
            v-if="ch.index === 33"
            scope="list"
            compact
            @open-login="emit('open-login')"
          />

          <div v-if="ch.subItems.length > 0" class="challenge-sublist">
            <div
              v-for="sub in ch.subItems"
              :key="sub.id"
              class="challenge-subitem-wrap"
            >
              <div
                class="challenge-subitem"
                :class="{ 'is-completed': sub.completed }"
              >
                <el-checkbox
                  size="small"
                  :model-value="sub.completed"
                  @update:model-value="(val) => store.toggleSubItem(ch.index, sub.id, Boolean(val))"
                />
                <span class="challenge-subitem__text">{{ isEn ? sub.textEn : sub.textCn }}</span>
                <span v-if="sub.target > 1" class="challenge-subitem__count">
                  {{ sub.current }}/{{ sub.target }}
                </span>
                <div v-if="subAction(sub.id)" class="challenge-subitem__market">
                  <el-button
                    v-if="!subAction(sub.id).directOnly"
                    link
                    size="small"
                    type="primary"
                    class="list-market-link"
                    :loading="isQueryLoading(subAction(sub.id).queryKey)"
                    @click="triggerAction(subAction(sub.id))"
                  >
                    {{ subAction(sub.id).label }}
                  </el-button>
                  <el-button
                    v-if="subAction(sub.id).hasDirectUrl"
                    link
                    size="small"
                    class="list-market-link"
                    @click="openDirect(subAction(sub.id).specId)"
                  >
                    {{ isEn ? 'Trade ↗' : '市集 ↗' }}
                  </el-button>
                </div>
                <el-tooltip
                  v-if="sub.hasManualOverride"
                  :content="isEn ? 'Restore synced status' : '恢复为同步状态'"
                  placement="top"
                >
                  <el-button
                    link
                    size="small"
                    class="challenge-subitem__reset"
                    @click="store.resetSubItemOverride(sub.id)"
                  >
                    <el-icon><RefreshLeft /></el-icon>
                  </el-button>
                </el-tooltip>
              </div>

              <ChallengeMarketResultPanel
                v-if="subAction(sub.id) && store.isMarketPanelOpen(subAction(sub.id).queryKey)"
                :query-key="subAction(sub.id).queryKey"
                :strategy-id="subAction(sub.id).strategyId"
                :spec-id="subAction(sub.id).specId"
                compact
                @open-login="emit('open-login')"
              />
            </div>
          </div>
        </div>
      </div>

      <el-empty
        v-if="filteredChallenges.length === 0"
        :image-size="48"
        :description="searchQuery.trim()
          ? (isEn ? 'No matching challenges' : '没有匹配的挑战项')
          : (isEn ? 'All 40 challenges completed' : '40 项挑战已全部完成')"
      />
    </div>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import { ArrowRight, RefreshLeft, Search } from '@element-plus/icons-vue'
import { useChallengesStore } from '@/stores/challenges.js'
import { getChallengeHeaderMarketAction, getSubItemMarketAction } from '../marketActions.js'
import ChallengeMarketResultPanel from './ChallengeMarketResultPanel.vue'
import ChallengeAtlasProgressPanel from './ChallengeAtlasProgressPanel.vue'

const emit = defineEmits(['open-login'])

const store = useChallengesStore()
const isEn = computed(() => store.lang === 'en')

function headerAction(challengeIndex) {
  return getChallengeHeaderMarketAction(challengeIndex, { scope: 'list', isEn: isEn.value })
}

function subAction(subId) {
  return getSubItemMarketAction(subId, { scope: 'list', isEn: isEn.value })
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

const searchQuery = ref('')
const onlyIncomplete = ref(true)
const expandedIds = ref([])

const expandedSet = computed(() => new Set(expandedIds.value))

function toggleExpand(index) {
  if (expandedSet.value.has(index)) {
    expandedIds.value = expandedIds.value.filter((id) => id !== index)
  } else {
    expandedIds.value = [...expandedIds.value, index]
  }
}

function formatChallengeRatio(ch) {
  return `${ch.current}/${ch.target}`
}

const filteredChallenges = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return store.challenges.filter((ch) => {
    if (onlyIncomplete.value && ch.completed) return false
    if (!q) return true
    if (`#${ch.index}` === q || String(ch.index) === q) return true
    const text = [
      ch.titleCn,
      ch.titleEn,
      ch.descCn,
      ch.descEn,
      ...(ch.subItems || []).flatMap((s) => [s.textCn, s.textEn])
    ].join(' ').toLowerCase()
    return text.includes(q)
  })
})
</script>

<style scoped lang="less">
.progress-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);
  border-radius: var(--border-radius-md);
  overflow: hidden;
}

.progress-panel__header {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border-lighter);
}

.progress-panel__filters {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.progress-panel__toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-regular);
  cursor: pointer;
  user-select: none;
}

.progress-panel__list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 0;
}

.challenge-row {
  border-bottom: 1px solid var(--border-lighter);

  &:last-child {
    border-bottom: none;
  }

  &.is-completed {
    .challenge-row__title {
      color: var(--text-secondary);
      text-decoration: line-through;
    }
  }
}

.challenge-row__main {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 14px;
  cursor: pointer;
  transition: background-color 0.14s ease;

  &:hover {
    background: var(--surface-hover, var(--el-fill-color-light));
  }
}

.challenge-row__index {
  flex: 0 0 auto;
  font-family: var(--font-numeric);
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}

.challenge-row__title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.challenge-row__meta {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.challenge-row__reset {
  padding: 2px;
  height: auto;
  color: var(--text-secondary);

  &:hover {
    color: var(--brand-color);
  }
}

.challenge-row__ratio {
  font-family: var(--font-numeric);
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;

  &.is-done {
    color: var(--success-color);
  }
}

.challenge-row__chevron {
  font-size: 12px;
  color: var(--text-secondary);
  transition: transform 0.16s ease;

  &.is-open {
    transform: rotate(90deg);
    color: var(--text-primary);
  }
}

.challenge-row__detail {
  margin: 0 12px 10px 36px;
  padding: 10px 12px;
  border-radius: var(--border-radius-sm);
  background: var(--surface-2, var(--el-fill-color-lighter));
}

.challenge-row__desc {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-regular);
}

.challenge-sublist {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.challenge-subitem {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--text-primary);

  &.is-completed {
    .challenge-subitem__text {
      color: var(--text-secondary);
      text-decoration: line-through;
    }
  }
}

.challenge-subitem__text {
  flex: 1 1 auto;
  min-width: 0;
  word-break: break-word;
}

.challenge-subitem__count {
  flex: 0 0 auto;
  font-family: var(--font-numeric);
  font-size: 12px;
  color: var(--brand-color);
  font-variant-numeric: tabular-nums;
}

.challenge-subitem__reset {
  flex: 0 0 auto;
  padding: 2px;
  height: auto;
  color: var(--text-secondary);
}

.challenge-row__desc-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 8px;

  .challenge-row__desc {
    margin-bottom: 0;
  }
}

.challenge-row__market-ops {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.challenge-subitem-wrap {
  display: flex;
  flex-direction: column;
}

.challenge-subitem__market {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.list-market-btn {
  padding: 2px 8px;
  height: 22px;
  font-size: 11.5px;
  margin-left: 0 !important;
}

.list-market-link {
  padding: 0 2px;
  height: 20px;
  font-size: 11px;
  margin-left: 0 !important;
}

@media (max-width: 1024px) {
  .progress-panel {
    height: auto;
    overflow: visible;
  }

  .progress-panel__list {
    overflow-y: visible;
  }
}
</style>
