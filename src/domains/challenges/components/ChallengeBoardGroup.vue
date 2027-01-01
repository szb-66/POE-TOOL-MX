<template>
  <section
    class="board-group"
    :class="{
      'board-group--completed': isCompleted,
      'board-group--collapsed': collapsed
    }"
  >
    <header
      class="board-group__head"
      :class="{ 'is-toggleable': isCompleted }"
      @click="handleToggleCollapse"
    >
      <div class="board-group__title-row">
        <span class="board-group__seq">
          {{ isEn ? `Board ${group.order}` : `天赋方案 ${group.order}` }}
        </span>
        <h3 class="board-group__title">{{ group.title }}</h3>
        <span v-if="isCompleted" class="board-group__done">
          {{ isEn ? 'Done' : '已完成' }}
        </span>
        <span v-if="atlasPlan" class="board-group__points">
          {{ atlasPlan.usedPoints }}/{{ atlasPlan.budget }} {{ isEn ? 'pts' : '点' }}
        </span>
        <el-tooltip
          v-if="respecBadgeText"
          :content="respecTooltipText"
          placement="top"
          :show-after="180"
        >
          <span
            class="board-group__respec"
            :class="{ 'board-group__respec--init': isInitialBoard }"
          >
            {{ respecBadgeText }}
          </span>
        </el-tooltip>
        <span v-if="group.waves.length > 1" class="board-group__shared">
          {{ isEn
            ? `${group.waves.length} waves·0 respec`
            : `${group.waves.length} 波共用·0 洗点` }}
        </span>
      </div>

      <div v-if="atlasPlan && !collapsed" class="board-group__actions" @click.stop>
        <el-button
          type="primary"
          size="small"
          class="board-group__btn"
          :loading="busyAction === 'board'"
          @click="emit('load-board', group)"
        >
          {{ isEn ? 'Load Board' : '载入天赋大盘' }}
        </el-button>
        <el-button
          size="small"
          class="board-group__btn"
          :loading="busyAction === 'overlay'"
          @click="emit('open-overlay', group)"
        >
          {{ isEn ? 'Overlay' : '游戏内天赋窗' }}
        </el-button>
        <el-button
          text
          size="small"
          class="board-group__btn board-group__btn--text"
          @click="emit('copy-url', group)"
        >
          {{ isEn ? 'Copy URL' : '复制链接' }}
        </el-button>
      </div>
      <span v-else-if="isCompleted" class="board-group__collapse-hint">
        {{ collapsed ? (isEn ? 'Expand' : '展开') : (isEn ? 'Collapse' : '收起') }}
      </span>
    </header>

    <div v-if="!collapsed" class="board-group__waves">
      <ChallengeWaveCard
        v-for="wave in group.waves"
        :key="wave.id"
        :wave="wave"
        :in-board-group="true"
        @open-login="emit('open-login')"
      />
    </div>
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useChallengesStore } from '@/stores/challenges.js'
import ChallengeWaveCard from './ChallengeWaveCard.vue'

const props = defineProps({
  group: {
    type: Object,
    required: true
  },
  busyAction: {
    type: String,
    default: ''
  }
})

const emit = defineEmits(['load-board', 'open-overlay', 'copy-url', 'open-login'])

const store = useChallengesStore()
const isEn = computed(() => store.lang === 'en')
const atlasPlan = computed(() => props.group.atlasPlan || props.group.atlasTree || null)
const isCompleted = computed(() => Boolean(props.group.completed))
const collapsed = ref(Boolean(props.group.completed))

watch(isCompleted, (done) => {
  collapsed.value = done
})

function handleToggleCollapse() {
  if (!isCompleted.value) return
  collapsed.value = !collapsed.value
}
const isInitialBoard = computed(() => (
  props.group.order === 1
  || !props.group.fromBoardGroupId
  || props.group.respecFromPrev === null
  || props.group.respecFromPrev === undefined
))

const respecBadgeText = computed(() => {
  if (!atlasPlan.value) return ''
  if (isInitialBoard.value) {
    return isEn.value ? 'Initial Tree' : '初始异界盘'
  }
  const respec = Number(props.group.respecFromPrev || 0)
  return isEn.value ? `Respec ${respec} pts` : `较上套洗 ${respec} 点`
})

const respecTooltipText = computed(() => {
  if (isInitialBoard.value) {
    return isEn.value
      ? 'First Atlas board in this sequence; shared across all waves in this group'
      : '首套刷图异界盘，组内所有波次共用此盘无需洗点'
  }
  const respec = Number(props.group.respecFromPrev || 0)
  const reused = Number(props.group.reusedFromPrev || 0)
  return isEn.value
    ? `Unallocate ${respec} nodes from the previous board while keeping ${reused} shared nodes intact`
    : `相对上套方案需重置 ${respec} 点、复用 ${reused} 点公共路径；切入后组内波次 0 洗点`
})
</script>

<style scoped lang="less">
.board-group {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-base);
  border-radius: var(--border-radius-md);
  background: var(--surface-1, var(--bg-primary));
  overflow: hidden;

  &--completed {
    opacity: 0.78;
  }

  &--collapsed .board-group__head {
    border-bottom: none;
  }
}

.board-group__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px 8px;
  flex-wrap: wrap;
  padding: 7px 12px;
  background: var(--surface-2, var(--el-fill-color-lighter));
  border-bottom: 1px solid var(--border-base);

  &.is-toggleable {
    cursor: pointer;
    user-select: none;
  }
}

.board-group__done {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  border-radius: var(--status-radius, 4px);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.5;
  background: var(--wave-respec-init-bg, rgba(103, 194, 58, 0.13));
  border: 1px solid var(--wave-respec-init-border, rgba(103, 194, 58, 0.32));
  color: var(--wave-respec-init-text, #95D475);
}

.board-group__collapse-hint {
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--text-secondary);
}

.board-group__title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
  flex: 1 1 auto;
}

.board-group__seq {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  padding: 1px 5px;
  border-radius: var(--status-radius, 4px);
  font-size: 11px;
  font-weight: 700;
  background: var(--board-seq-bg, rgba(217, 161, 74, 0.16));
  border: 1px solid var(--board-seq-border, rgba(217, 161, 74, 0.36));
  color: var(--board-seq-text, var(--brand-color));
  white-space: nowrap;
}

.board-group__title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.3;
  white-space: nowrap;
}

.board-group__points {
  flex: 0 0 auto;
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
}

.board-group__respec {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  border-radius: var(--status-radius, 4px);
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
  cursor: default;
  white-space: nowrap;
  background: var(--wave-respec-bg, rgba(217, 161, 74, 0.14));
  border: 1px solid var(--wave-respec-border, rgba(217, 161, 74, 0.34));
  color: var(--wave-respec-text, #EBC57F);

  &--init {
    background: var(--wave-respec-init-bg, rgba(103, 194, 58, 0.13));
    border-color: var(--wave-respec-init-border, rgba(103, 194, 58, 0.32));
    color: var(--wave-respec-init-text, #95D475);
  }
}

.board-group__shared {
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.board-group__actions {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.board-group__btn {
  margin-left: 0 !important;
  padding: 3px 7px !important;
  height: 24px !important;
  font-size: 11px !important;

  &--text {
    padding: 3px 5px !important;
  }
}

.board-group__waves {
  display: flex;
  flex-direction: column;
}
</style>

<style lang="less">
html.app-light-theme .board-group {
  --board-seq-bg: rgba(196, 129, 26, 0.13);
  --board-seq-border: rgba(168, 102, 12, 0.34);
  --board-seq-text: #7A4806;
  --wave-respec-bg: rgba(180, 116, 20, 0.11);
  --wave-respec-border: rgba(168, 102, 12, 0.32);
  --wave-respec-text: #7A4806;
  --wave-respec-init-bg: rgba(46, 139, 55, 0.10);
  --wave-respec-init-border: rgba(46, 139, 55, 0.28);
  --wave-respec-init-text: #276B2E;
}
</style>
