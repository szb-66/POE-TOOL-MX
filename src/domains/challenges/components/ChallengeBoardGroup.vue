<template>
  <section class="board-group">
    <header class="board-group__head">
      <div class="board-group__title-row">
        <span class="board-group__seq">
          {{ isEn ? `Board ${group.order}` : `天赋方案 ${group.order}` }}
        </span>
        <h3 class="board-group__title">{{ group.title }}</h3>
        <span v-if="atlasPlan" class="board-group__points">
          {{ atlasPlan.usedPoints }} / {{ atlasPlan.budget }} {{ isEn ? 'pts' : '点' }}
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
            ? `${group.waves.length} waves · 0 respec inside`
            : `涵盖 ${group.waves.length} 个波次 · 盘内 0 洗点` }}
        </span>
      </div>

      <div v-if="atlasPlan" class="board-group__actions">
        <el-button
          type="primary"
          size="small"
          :loading="busyAction === 'board'"
          @click="emit('load-board', group)"
        >
          {{ isEn ? 'Load Atlas Board' : '载入天赋大盘' }}
        </el-button>
        <el-button
          size="small"
          :loading="busyAction === 'overlay'"
          @click="emit('open-overlay', group)"
        >
          {{ isEn ? 'In-Game Overlay' : '游戏内天赋窗' }}
        </el-button>
        <el-button
          text
          size="small"
          @click="emit('copy-url', group)"
        >
          {{ isEn ? 'Copy URL' : '复制链接' }}
        </el-button>
      </div>
    </header>

    <div class="board-group__waves">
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
import { computed } from 'vue'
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
  const reused = Number(props.group.reusedFromPrev || 0)
  if (isEn.value) {
    return reused > 0 ? `Respec ${respec} pts · Keep ${reused}` : `Respec ${respec} pts`
  }
  return reused > 0 ? `较上套需洗 ${respec} 点 · 复用 ${reused} 点` : `较上套需洗 ${respec} 点`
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
}

.board-group__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  flex-wrap: wrap;
  padding: 11px 16px;
  background: var(--surface-2, var(--el-fill-color-lighter));
  border-bottom: 1px solid var(--border-base);
}

.board-group__title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
  flex: 1 1 260px;
}

.board-group__seq {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--status-radius, 4px);
  font-size: 11.5px;
  font-weight: 700;
  background: var(--board-seq-bg, rgba(217, 161, 74, 0.16));
  border: 1px solid var(--board-seq-border, rgba(217, 161, 74, 0.36));
  color: var(--board-seq-text, var(--brand-color));
}

.board-group__title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
}

.board-group__points {
  flex: 0 0 auto;
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.board-group__respec {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--status-radius, 4px);
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.5;
  cursor: default;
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
  font-size: 11.5px;
  color: var(--text-secondary);
}

.board-group__actions {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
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
