<template>
  <article v-if="steps.length > 0" class="quick-card">
    <header class="quick-card__head">
      <div class="quick-card__title-wrap">
        <span class="diff-dot diff-dot--1" aria-hidden="true" />
        <h3 class="quick-card__title">{{ isEn ? 'Quick Zero-Respec Tasks' : '随手速通阶段' }}</h3>
        <span class="quick-card__sub">{{ isEn ? `${steps.length} items · No Atlas respec` : `${steps.length} 项 · 无需改异界盘` }}</span>
      </div>
    </header>

    <div class="quick-card__body">
      <div v-for="step in steps" :key="step.challengeIndex" class="quick-row">
        <el-checkbox
          :model-value="false"
          @update:model-value="() => store.toggleChallenge(step.challengeIndex, true)"
        />
        <div class="quick-row__content">
          <div class="quick-row__line">
            <span class="quick-row__index">#{{ step.challengeIndex }}</span>
            <span class="quick-row__name">{{ step.title }}</span>
            <span class="quick-row__progress">{{ step.current }}/{{ step.target }}</span>
            <span v-if="synergyLabel(step)" class="quick-row__synergy">{{ synergyLabel(step) }}</span>
          </div>
          <p v-if="step.description" class="quick-row__desc">{{ step.description }}</p>
          <p v-if="step.tip && step.tip !== step.description" class="quick-row__tip">
            <span class="quick-row__tip-label">{{ isEn ? 'Tip: ' : '提示：' }}</span>{{ step.tip }}
          </p>
        </div>
      </div>
    </div>
  </article>
</template>

<script setup>
import { computed } from 'vue'
import { useChallengesStore } from '@/stores/challenges.js'

defineProps({
  steps: {
    type: Array,
    default: () => []
  }
})

const store = useChallengesStore()
const isEn = computed(() => store.lang === 'en')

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
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);
  border-radius: var(--border-radius-md);
  padding: 14px 16px;
}

.quick-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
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
}

.quick-card__title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.quick-card__sub {
  font-size: 12px;
  color: var(--text-secondary);
}

.quick-card__body {
  background: var(--surface-2, var(--el-fill-color-lighter));
  border-radius: var(--border-radius-sm);
  padding: 4px 12px;
}

.quick-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border-lighter);

  &:last-child {
    border-bottom: none;
  }
}

.quick-row__content {
  flex: 1 1 auto;
  min-width: 0;
}

.quick-row__line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 13px;
}

.quick-row__index {
  font-family: var(--font-numeric);
  font-size: 12px;
  color: var(--text-secondary);
}

.quick-row__name {
  font-weight: 500;
  color: var(--text-primary);
}

.quick-row__progress {
  font-family: var(--font-numeric);
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}

.quick-row__synergy {
  font-size: 12px;
  color: var(--brand-color);
}

.quick-row__desc {
  margin: 3px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
  word-break: break-word;
}

.quick-row__tip {
  margin: 2px 0 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-regular);
}

.quick-row__tip-label {
  color: var(--text-secondary);
}
</style>
