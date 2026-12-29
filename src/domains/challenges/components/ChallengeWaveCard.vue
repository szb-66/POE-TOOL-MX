<template>
  <article class="wave-card">
    <header class="wave-card__head">
      <div class="wave-card__title-group">
        <span
          class="diff-dot"
          :class="`diff-dot--${wave.difficulty || 2}`"
          :title="difficultyTitle"
          aria-hidden="true"
        />
        <span class="wave-card__seq">{{ isEn ? `Wave ${wave.order}` : `波次 ${wave.order}` }}</span>
        <h3 class="wave-card__title">{{ wave.title }}</h3>
      </div>

      <div class="wave-card__stats">
        <span v-if="wave.estimatedMaps > 0" class="wave-card__maps">
          {{ isEn ? `~${wave.estimatedMaps} maps` : `约 ${wave.estimatedMaps} 图` }}
        </span>
        <span v-if="waveCostText" class="wave-card__cost">
          {{ waveCostText }}
        </span>
      </div>
    </header>

    <!-- 刷图配套行：真实丝线/耗材图标裸显，不套多余内边距外框 -->
    <div v-if="hasMapSetupDetails" class="wave-setup">
      <div v-if="wave.mapSetup.threads.length > 0 || wave.mapSetup.extras.length > 0" class="wave-setup__items">
        <span
          v-for="item in wave.mapSetup.threads"
          :key="item.id"
          class="setup-item"
          :title="item.tooltip"
        >
          <img
            v-if="resolveThreadIcon(item.id)"
            :src="resolveThreadIcon(item.id)"
            class="setup-item__icon"
            width="22"
            height="22"
            alt=""
          />
          <span class="setup-item__label">{{ item.shortLabel }} ×{{ item.count }}</span>
          <span v-if="item.priceText" class="setup-item__price">{{ item.priceText }}</span>
        </span>

        <span
          v-for="extra in wave.mapSetup.extras"
          :key="extra.id"
          class="setup-item"
          :title="extra.name"
        >
          <img
            v-if="resolveConsumableIcon(extra.id)"
            :src="resolveConsumableIcon(extra.id)"
            class="setup-item__icon"
            width="22"
            height="22"
            alt=""
          />
          <span class="setup-item__label">
            {{ extra.shortLabel }}<template v-if="extra.count > 1"> ×{{ extra.count }}</template>
          </span>
          <span v-if="extra.priceText" class="setup-item__price">{{ extra.priceText }}</span>
        </span>
      </div>

      <div class="wave-setup__meta">
        <span v-if="wave.mapSetup.influenceId && wave.mapSetup.influenceId !== 'any'" class="setup-meta__item">
          {{ isEn ? 'Influence:' : '势力：' }}<strong>{{ wave.mapSetup.influenceLabel }}</strong>
        </span>
        <span class="setup-meta__item">
          {{ mapRequirementText }}
        </span>
        <span v-if="wave.mapSetup.mapHint" class="setup-meta__hint">
          {{ wave.mapSetup.mapHint }}
        </span>
      </div>
    </div>

    <!-- 二级柔底区块：本波次同步推进清单（无多余边框套娃） -->
    <div class="wave-targets">
      <div
        v-for="target in primaryTargets"
        :key="`${wave.id}-${target.challengeIndex}`"
        class="wave-target-group"
      >
        <div class="wave-target-group__head">
          <el-checkbox
            v-if="target.subItems.length === 0"
            size="small"
            :model-value="false"
            @update:model-value="() => store.toggleChallenge(target.challengeIndex, true)"
          />
          <span class="wave-target-group__index">#{{ target.challengeIndex }}</span>
          <span class="wave-target-group__name">{{ target.title }}</span>
          <span v-if="target.subItems.length === 0" class="wave-target-group__progress">
            {{ target.current }}/{{ target.target }}
          </span>
        </div>

        <p
          v-if="target.description"
          class="wave-target-group__desc"
          :class="{ 'is-indented': target.subItems.length === 0 }"
        >
          {{ target.description }}
        </p>

        <div v-if="target.subItems.length > 0" class="wave-subitems">
          <div
            v-for="sub in target.subItems"
            :key="sub.id"
            class="wave-subitem"
            :class="{ 'is-completed': sub.completed }"
          >
            <el-checkbox
              size="small"
              :model-value="sub.completed"
              @update:model-value="(val) => store.toggleSubItem(target.challengeIndex, sub.id, Boolean(val))"
            />
            <span class="wave-subitem__text">{{ sub.text }}</span>
            <span v-if="sub.target > 1" class="wave-subitem__count">
              {{ sub.current }}/{{ sub.target }}
              <em v-if="!sub.completed && sub.current > 0" class="wave-subitem__remain">
                {{ isEn ? `(${sub.remaining} left)` : `差 ${sub.remaining}` }}
              </em>
            </span>
          </div>
        </div>
      </div>

      <div v-if="synergyTargets.length > 0" class="wave-synergy-strip">
        <span class="wave-synergy-strip__label">{{ isEn ? 'Also progresses:' : '顺带推进：' }}</span>
        <div class="wave-synergy-strip__list">
          <span
            v-for="target in synergyTargets"
            :key="`${wave.id}-syn-${target.challengeIndex}`"
            class="wave-synergy-item"
          >
            <el-checkbox
              size="small"
              :model-value="false"
              @update:model-value="() => store.toggleChallenge(target.challengeIndex, true)"
            />
            <el-tooltip
              :disabled="!target.description"
              placement="top"
              :show-after="180"
            >
              <template #content>
                <div style="max-width: 320px; line-height: 1.5; white-space: normal;">
                  {{ target.description }}
                </div>
              </template>
              <span class="wave-synergy-item__text" :class="{ 'has-desc': Boolean(target.description) }">
                #{{ target.challengeIndex }} {{ target.title }}
                <em v-if="target.target > 1" class="wave-synergy-item__count">{{ target.current }}/{{ target.target }}</em>
              </span>
            </el-tooltip>
          </span>
        </div>
      </div>
    </div>

    <!-- 推荐联合异界天赋盘操作条 -->
    <footer v-if="wave.atlasPlan" class="wave-atlas">
      <div class="wave-atlas__info">
        <span class="wave-atlas__points">
          {{ wave.atlasPlan.usedPoints }} / {{ wave.atlasPlan.budget }} {{ isEn ? 'pts' : '点' }}
        </span>
        <span v-if="activeMechanicSummary" class="wave-atlas__mechanics">
          {{ activeMechanicSummary }}
        </span>
      </div>

      <div class="wave-atlas__actions">
        <el-button
          type="primary"
          size="small"
          :loading="busyAction === 'board'"
          @click="emit('load-atlas', wave)"
        >
          {{ isEn ? 'Load Atlas Board' : '载入天赋大盘' }}
        </el-button>
        <el-button
          size="small"
          :loading="busyAction === 'overlay'"
          @click="emit('open-overlay', wave)"
        >
          {{ isEn ? 'In-Game Overlay' : '游戏内天赋窗' }}
        </el-button>
        <el-button
          text
          size="small"
          @click="emit('copy-url', wave)"
        >
          {{ isEn ? 'Copy URL' : '复制链接' }}
        </el-button>
      </div>
    </footer>
  </article>
</template>

<script setup>
import { computed } from 'vue'
import { formatCompactChaos } from '../../../../shared/atlasTreeVariantPricing.js'
import { useChallengesStore } from '@/stores/challenges.js'
import { resolveConsumableIcon, resolveThreadIcon } from '../threadIcons.js'

const props = defineProps({
  wave: {
    type: Object,
    required: true
  },
  busyAction: {
    type: String,
    default: ''
  }
})

const emit = defineEmits(['load-atlas', 'open-overlay', 'copy-url'])

const store = useChallengesStore()
const isEn = computed(() => store.lang === 'en')

const difficultyTitle = computed(() => {
  const d = props.wave.difficulty || 2
  const map = isEn.value
    ? { 1: 'Easy', 2: 'Normal', 3: 'Medium', 4: 'Hard', 5: 'Endgame' }
    : { 1: '轻松', 2: '常规', 3: '中等', 4: '偏难', 5: '终局高压' }
  return map[d] || ''
})

const waveCostText = computed(() => {
  const perMap = props.wave.perMapChaos
  const total = props.wave.waveEstimatedChaos
  if (!perMap) return ''
  const perStr = formatCompactChaos(perMap)
  if (!total) return isEn.value ? `~${perStr}C / map` : `单图 ~${perStr}C`
  const totalStr = formatCompactChaos(total)
  return isEn.value
    ? `~${perStr}C/map · ~${totalStr}C`
    : `单图 ~${perStr}C · 约 ${totalStr}C`
})

const hasMapSetupDetails = computed(() => {
  const s = props.wave.mapSetup
  if (!s) return false
  return Boolean(
    s.threads?.length ||
    s.extras?.length ||
    (s.influenceId && s.influenceId !== 'any') ||
    s.mapHint
  )
})

const mapRequirementText = computed(() => {
  const s = props.wave.mapSetup
  if (!s) return ''
  const parts = []
  if (s.minTier > 1) parts.push(`T${s.minTier}+`)
  if (s.minAtlasDrops > 0) {
    parts.push(isEn.value ? `Atlas Drops >=${s.minAtlasDrops}%` : `异界掉落 ≥${s.minAtlasDrops}%`)
  }
  if (!parts.length && s.mapPoolLabel) parts.push(s.mapPoolLabel)
  return parts.join(' · ')
})

const primaryTargets = computed(() => {
  const all = props.wave.targets || []
  const primary = all.filter((t) => t.role !== 'synergy')
  return primary.length > 0 ? primary : all
})

const synergyTargets = computed(() => {
  const all = props.wave.targets || []
  const primary = all.filter((t) => t.role !== 'synergy')
  return primary.length > 0 ? all.filter((t) => t.role === 'synergy') : []
})

const activeMechanicSummary = computed(() => {
  const mods = props.wave.atlasPlan?.activeModules || []
  return mods
    .slice(0, 5)
    .map((m) => m.name)
    .filter(Boolean)
    .join(' · ')
})
</script>

<style scoped lang="less">
.wave-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);
  border-radius: var(--border-radius-md);
}

.wave-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.wave-card__title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}

.diff-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;

  &--1 { background: var(--success-color); }
  &--2 { background: var(--info-color, #376c9e); }
  &--3 { background: var(--brand-color); }
  &--4 { background: var(--warning-color); }
  &--5 { background: var(--danger-color); }
}

.wave-card__seq {
  flex: 0 0 auto;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.wave-card__title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
}

.wave-card__stats {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-family: var(--font-numeric);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.wave-card__maps {
  font-weight: 600;
  color: var(--text-primary);
}

.wave-card__cost {
  color: var(--brand-color);
}

.wave-targets {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--border-radius-sm);
  background: var(--surface-2, var(--el-fill-color-lighter));
}

.wave-target-group {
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

.wave-target-group__head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}

.wave-target-group__index {
  font-family: var(--font-numeric);
  font-size: 12px;
  color: var(--text-secondary);
}

.wave-target-group__name {
  font-weight: 500;
  color: var(--text-primary);
}

.wave-target-group__progress {
  font-family: var(--font-numeric);
  font-size: 12px;
  color: var(--brand-color);
  font-variant-numeric: tabular-nums;
}

.wave-target-group__synergy {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-secondary);
}

.wave-target-group__desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
  word-break: break-word;

  &.is-indented {
    padding-left: 20px;
  }

  & + .wave-subitems {
    margin-top: 2px;
  }
}

.wave-subitems {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-left: 16px;
}

.wave-subitem {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-regular);

  &.is-completed {
    color: var(--text-secondary);
    text-decoration: line-through;
  }
}

.wave-subitem__text {
  flex: 1 1 auto;
  min-width: 0;
}

.wave-subitem__count {
  flex: 0 0 auto;
  font-family: var(--font-numeric);
  font-size: 12px;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}

.wave-subitem__remain {
  font-style: normal;
  margin-left: 4px;
  color: var(--brand-color);
}

.wave-synergy-strip {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-lighter);
  font-size: 12px;
}

.wave-synergy-strip__label {
  flex: 0 0 auto;
  color: var(--text-secondary);
  line-height: 22px;
}

.wave-synergy-strip__list {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
}

.wave-synergy-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-regular);
  line-height: 22px;
}

.wave-synergy-item__text {
  &.has-desc {
    cursor: default;
    transition: color 0.14s ease;

    &:hover {
      color: var(--text-primary);
    }
  }
}

.wave-synergy-item__count {
  font-style: normal;
  font-family: var(--font-numeric);
  font-size: 11px;
  color: var(--text-secondary);
  margin-left: 2px;
}

.wave-setup {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.wave-setup__items {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
}

.setup-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 13px;
  color: var(--text-primary);
}

.setup-item__icon {
  display: block;
  width: 22px;
  height: 22px;
  object-fit: contain;
  flex: 0 0 auto;
}

.setup-item__label {
  font-weight: 500;
}

.setup-item__price {
  font-family: var(--font-numeric);
  font-size: 12px;
  color: var(--text-secondary);
}

.wave-setup__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  font-size: 12px;
  color: var(--text-regular);

  strong {
    color: var(--text-primary);
    font-weight: 600;
  }
}

.setup-meta__hint {
  color: var(--text-secondary);
}

.wave-atlas {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 10px;
  border-top: 1px solid var(--border-lighter);
}

.wave-atlas__info {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1 1 200px;
}

.wave-atlas__points {
  flex: 0 0 auto;
  font-family: var(--font-numeric);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}

.wave-atlas__mechanics {
  font-size: 12px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wave-atlas__actions {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
</style>
