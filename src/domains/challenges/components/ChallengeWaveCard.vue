<template>
  <article
    class="wave-card"
    :class="{
      'wave-card--targeted': isTargeted,
      'wave-card--in-group': inBoardGroup
    }"
  >
    <header class="wave-card__head">
      <div class="wave-card__title-group">
        <span
          class="diff-dot"
          :class="`diff-dot--${wave.difficulty || 2}`"
          :title="difficultyTitle"
          aria-hidden="true"
        />
        <span v-if="isTargeted" class="wave-card__kind-tag wave-card__kind-tag--targeted">
          {{ isEn ? 'Targeted Maps / Bosses' : '特定地图 / 首领' }}
        </span>
        <span v-else class="wave-card__seq">
          {{ isEn ? `Mapping Wave ${mappingSeq}` : `刷图波次 ${mappingSeq}` }}
        </span>
        <h3 class="wave-card__title">{{ wave.title }}</h3>
        <span v-if="isTargeted" class="wave-card__no-respec">
          {{ isEn ? 'No Atlas respec' : '无需改异界盘' }}
        </span>
        <span v-else-if="inBoardGroup && wave.sameBoardAsPrev" class="wave-card__zero-respec">
          {{ isEn ? 'Same board · 0 respec' : '同盘 0 洗点' }}
        </span>
      </div>

      <div class="wave-card__stats">
        <el-tooltip
          v-if="wave.estimatedMaps > 0"
          :disabled="synergyTargets.length === 0"
          :content="mapsTooltipText"
          placement="top"
          :show-after="180"
        >
          <span
            class="wave-card__maps"
            :class="{ 'has-tooltip': synergyTargets.length > 0 }"
          >
            {{ isEn ? `~${wave.estimatedMaps} maps` : `约 ${wave.estimatedMaps} 图` }}
          </span>
        </el-tooltip>
        <span v-if="waveCostText" class="wave-card__cost">
          {{ waveCostText }}
        </span>
      </div>
    </header>

    <!-- 三段式执行指引：准备什么 / 打什么图 / 怎么去打（由波次挂载的主攻与全部顺带目标自动编译） -->
    <div v-if="hasPrepItems" class="wave-exec-row wave-setup">
      <div class="wave-exec-row__line">
        <span class="wave-exec-label">{{ isEn ? 'Prep' : '准备什么' }}</span>
        <div class="wave-setup__items">
          <el-tooltip
            v-for="item in prepThreads"
            :key="`t-${item.id}`"
            :content="threadTooltip(item)"
            placement="top"
            :show-after="200"
          >
            <span
              class="setup-item is-clickable"
              :class="{ 'is-active': activeSetupKey === threadAction(item.id)?.queryKey && store.isMarketPanelOpen(activeSetupKey) }"
              role="button"
              tabindex="0"
              @click="handleClickThread(item.id)"
              @keydown.enter.prevent="handleClickThread(item.id)"
            >
              <img
                v-if="resolveThreadIcon(item.id)"
                :src="resolveThreadIcon(item.id)"
                class="setup-item__icon"
                width="20"
                height="20"
                alt=""
              />
              <span class="setup-item__label">{{ item.shortLabel }} ×{{ item.count }}</span>
              <span v-if="item.priceText" class="setup-item__price">{{ item.priceText }}</span>
              <span v-if="item.sourceRefs?.length" class="exec-ref">{{ formatRefs(item.sourceRefs) }}</span>
            </span>
          </el-tooltip>

          <el-tooltip
            v-for="extra in prepConsumables"
            :key="`c-${extra.id}`"
            :content="consumableTooltip(extra)"
            placement="top"
            :show-after="200"
          >
            <span
              class="setup-item setup-item--consumable"
              :class="{
                'is-clickable': Boolean(resolvePrepConsumableAction(extra)),
                'is-optional': extra.optional,
                'is-active': activeSetupKey === resolvePrepConsumableAction(extra)?.queryKey && store.isMarketPanelOpen(activeSetupKey)
              }"
              :role="resolvePrepConsumableAction(extra) ? 'button' : undefined"
              :tabindex="resolvePrepConsumableAction(extra) ? 0 : undefined"
              @click="handleClickPrepConsumable(extra)"
              @keydown.enter.prevent="handleClickPrepConsumable(extra)"
            >
              <img
                v-if="resolveConsumableIcon(extra.id)"
                :src="resolveConsumableIcon(extra.id)"
                class="setup-item__icon"
                width="20"
                height="20"
                alt=""
              />
              <span class="setup-item__label">
                {{ extra.label }}<template v-if="extra.countPerMap > 1"> ×{{ extra.countPerMap }}</template><template v-else-if="extra.countPerMap === 1 && extra.mode === 'per_map'"> {{ isEn ? '×1/map' : '×1/图' }}</template>
              </span>
              <span v-if="extra.priceText" class="setup-item__price">{{ extra.priceText }}</span>
              <span v-if="extra.sourceRefs?.length" class="exec-ref">{{ formatRefs(extra.sourceRefs) }}</span>
            </span>
          </el-tooltip>
        </div>
      </div>

      <ChallengeMarketResultPanel
        v-if="activeSetupAction && store.isMarketPanelOpen(activeSetupAction.queryKey)"
        :query-key="activeSetupAction.queryKey"
        :spec-id="activeSetupAction.specId"
        :title="activeSetupAction.title"
        @open-login="emit('open-login')"
      />
    </div>

    <!-- 打什么图：结构化地图硬门槛胶囊 -->
    <div v-if="hasPrerequisites" class="wave-prereq" role="note" :aria-label="isEn ? 'Map requirements' : '打什么图'">
      <div class="wave-prereq__head">
        <span class="wave-prereq__badge">
          <el-icon class="wave-prereq__icon" aria-hidden="true"><Warning /></el-icon>
          <span>{{ isEn ? 'Map' : '打什么图' }}</span>
        </span>

        <div v-if="prerequisiteChips.length > 0" class="wave-prereq__chips">
          <span
            v-for="chip in prerequisiteChips"
            :key="chip.key"
            class="prereq-chip"
            :class="`prereq-chip--${chip.kind}`"
          >
            <template v-if="chip.prefix">
              <span class="prereq-chip__prefix">{{ chip.prefix }}</span>
              <strong class="prereq-chip__strong">{{ chip.text }}</strong>
            </template>
            <template v-else>{{ chip.text }}</template>
          </span>
        </div>
      </div>

      <p v-if="showPrereqNote" class="wave-prereq__note">
        {{ prerequisiteNote }}
      </p>
    </div>

    <!-- 怎么去打：全量涵盖主攻与全部顺带目标的局内动作清单（绝不截断） -->
    <div v-if="executionActions.length > 0" class="wave-actions" role="region" :aria-label="isEn ? 'In-map actions' : '怎么去打'">
      <span class="wave-exec-label wave-actions__label">{{ isEn ? 'How to run' : '怎么去打' }}</span>
      <ul class="wave-actions__list">
        <li v-for="act in executionActions" :key="act.key" class="wave-actions__item">
          <span class="wave-actions__text">{{ act.text }}</span>
          <span v-if="act.sourceRefs?.length" class="exec-ref">{{ formatRefs(act.sourceRefs) }}</span>
        </li>
      </ul>
    </div>

    <!-- 默认展开的精简挑战明细（上方照做、下方随手核对与勾选） -->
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
          <el-tooltip
            :disabled="!target.description"
            placement="top"
            :show-after="220"
          >
            <template #content>
              <div style="max-width: 340px; line-height: 1.5; white-space: normal;">
                {{ target.description }}
              </div>
            </template>
            <span class="wave-target-group__name" :class="{ 'has-desc': Boolean(target.description) }">
              {{ target.title }}
            </span>
          </el-tooltip>
          <span v-if="target.subItems.length === 0" class="wave-target-group__progress">
            {{ target.current }}/{{ target.target }}
          </span>

          <div v-if="targetAction(target.challengeIndex)" class="wave-target-group__actions">
            <el-button
              size="small"
              :type="targetAction(target.challengeIndex).kind === 'strategy' ? 'primary' : ''"
              plain
              class="wave-market-btn"
              :loading="isQueryLoading(targetAction(target.challengeIndex).queryKey)"
              @click="triggerAction(targetAction(target.challengeIndex))"
            >
              {{ targetAction(target.challengeIndex).label }}
            </el-button>
            <el-button
              v-if="targetAction(target.challengeIndex).hasDirectUrl"
              link
              size="small"
              class="wave-market-link"
              @click="openDirect(targetAction(target.challengeIndex).specId)"
            >
              {{ isEn ? 'Trade ↗' : '市集 ↗' }}
            </el-button>
          </div>
        </div>

        <ChallengeMarketResultPanel
          v-if="targetAction(target.challengeIndex) && store.isMarketPanelOpen(targetAction(target.challengeIndex).queryKey)"
          :query-key="targetAction(target.challengeIndex).queryKey"
          :strategy-id="targetAction(target.challengeIndex).strategyId"
          :spec-id="targetAction(target.challengeIndex).specId"
          @open-login="emit('open-login')"
        />

        <div v-if="target.subItems.length > 0" class="wave-subitems">
          <div
            v-for="sub in target.subItems"
            :key="sub.id"
            class="wave-subitem-wrap"
          >
            <div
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

              <div v-if="!sub.completed && subAction(sub.id)" class="wave-subitem__actions">
                <el-button
                  v-if="!subAction(sub.id).directOnly"
                  size="small"
                  plain
                  class="wave-market-btn"
                  :loading="isQueryLoading(subAction(sub.id).queryKey)"
                  @click="triggerAction(subAction(sub.id))"
                >
                  {{ subAction(sub.id).label }}
                </el-button>
                <el-button
                  v-if="subAction(sub.id).hasDirectUrl"
                  link
                  size="small"
                  class="wave-market-link"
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
      </div>

      <ChallengeAtlasProgressPanel
        v-if="overlapMavenGroups.length > 0"
        mode="embedded"
        :scope="waveScope"
        :filter-group-ids="overlapMavenGroups"
        :show-kirac-reminder="Boolean(atlasOverlap?.kiracReminder)"
        :extra-note="overlapSummaryText"
        @open-login="emit('open-login')"
      />
      <div v-else-if="overlapSummaryText" class="wave-atlas-overlap-note">
        <span class="wave-atlas-overlap-note__tag">#33</span>
        <span class="wave-atlas-overlap-note__text">{{ overlapSummaryText }}</span>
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

    <!-- 推荐联合异界天赋盘操作条（仅独立卡片渲染；位于方案组内时已统一上提到方案组头部） -->
    <footer v-if="wave.atlasPlan && !inBoardGroup" class="wave-atlas">
      <div class="wave-atlas__info">
        <span class="wave-atlas__points">
          {{ wave.atlasPlan.usedPoints }} / {{ wave.atlasPlan.budget }} {{ isEn ? 'pts' : '点' }}
        </span>
        <el-tooltip
          v-if="respecBadgeText"
          :content="respecTooltipText"
          placement="top"
          :show-after="180"
        >
          <span
            class="wave-atlas__respec"
            :class="{ 'wave-atlas__respec--init': isInitialMappingTree }"
          >
            {{ respecBadgeText }}
          </span>
        </el-tooltip>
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
import { computed, ref } from 'vue'
import { Warning } from '@element-plus/icons-vue'
import { formatCompactChaos } from '../../../../shared/atlasTreeVariantPricing.js'
import { useChallengesStore } from '@/stores/challenges.js'
import {
  getChallengeHeaderMarketAction,
  getConsumableMarketAction,
  getSubItemMarketAction,
  getThreadMarketAction
} from '../marketActions.js'
import { resolveConsumableIcon, resolveThreadIcon } from '../threadIcons.js'
import ChallengeMarketResultPanel from './ChallengeMarketResultPanel.vue'
import ChallengeAtlasProgressPanel from './ChallengeAtlasProgressPanel.vue'

const props = defineProps({
  wave: {
    type: Object,
    required: true
  },
  inBoardGroup: {
    type: Boolean,
    default: false
  },
  busyAction: {
    type: String,
    default: ''
  }
})

const emit = defineEmits(['load-atlas', 'open-overlay', 'copy-url', 'open-login'])

const store = useChallengesStore()
const isEn = computed(() => store.lang === 'en')
const activeSetupAction = ref(null)
const activeSetupKey = computed(() => activeSetupAction.value?.queryKey || '')
const waveScope = computed(() => `wave:${props.wave.id}`)

function threadAction(threadId) {
  return getThreadMarketAction(threadId, { scope: waveScope.value, isEn: isEn.value })
}

function consumableAction(consumableId) {
  return getConsumableMarketAction(consumableId, { scope: waveScope.value, isEn: isEn.value })
}

function threadTooltip(item) {
  const base = item.tooltip || item.shortLabel || ''
  const hint = isEn.value ? 'Click for live listings & Hideout teleport' : '点击查实时挂单与去藏身处'
  return base ? `${base} · ${hint}` : hint
}

function resolvePrepConsumableAction(item) {
  if (!item) return null
  if (item.marketSpecId) {
    return {
      kind: 'single_item',
      strategyId: '',
      specId: item.marketSpecId,
      queryKey: `${waveScope.value}:item:${item.marketSpecId}`,
      title: item.label || item.labelCn || item.id,
      hasDirectUrl: true
    }
  }
  return consumableAction(item.id)
}

function consumableTooltip(extra) {
  const base = extra.label || extra.name || extra.shortLabel || ''
  if (!resolvePrepConsumableAction(extra)) return base
  const hint = isEn.value ? 'Click for live listings & Hideout teleport' : '点击查实时挂单与去藏身处'
  return base ? `${base} · ${hint}` : hint
}

function handleClickThread(threadId) {
  const action = threadAction(threadId)
  if (!action) return
  activeSetupAction.value = action
  triggerAction(action)
}

function handleClickPrepConsumable(item) {
  const action = resolvePrepConsumableAction(item)
  if (!action) return
  activeSetupAction.value = action
  triggerAction(action)
}

function formatRefs(refs) {
  if (!Array.isArray(refs) || refs.length === 0) return ''
  return refs.join(' ')
}

function targetAction(challengeIndex) {
  return getChallengeHeaderMarketAction(challengeIndex, { scope: waveScope.value, isEn: isEn.value })
}

function subAction(subId) {
  return getSubItemMarketAction(subId, { scope: waveScope.value, isEn: isEn.value })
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

const executionGuide = computed(() => props.wave.executionGuide || null)
const prepThreads = computed(() => (
  executionGuide.value?.prep?.threads || props.wave.mapSetup?.threads || []
))
const prepConsumables = computed(() => (
  executionGuide.value?.prep?.consumables || props.wave.mapSetup?.extras || []
))
const hasPrepItems = computed(() => (
  prepThreads.value.length > 0 || prepConsumables.value.length > 0
))
const executionActions = computed(() => (
  Array.isArray(executionGuide.value?.actions) ? executionGuide.value.actions : []
))

function resolveMapTierChip(setup, en) {
  if (!setup) return ''
  const pool = setup.mapPool || 'any'
  const minTier = Number(setup.minTier || 0)

  switch (pool) {
    case 't16':
      return en ? 'Rare T16+' : 'T16+ 稀有图'
    case 'guardian_conqueror':
      return en ? 'Rare T16 Guardian / Conqueror' : 'T16 稀有守卫/征服者图'
    case 'originator':
      return en ? '8-Mod Originator Maps' : 'T16.5 起源者 8 词图'
    case 'nightmare':
      return en ? 'T17 Nightmare Maps' : 'T17 梦魇图'
    case 'uber_pinnacle':
      return en ? 'Lv85 Uber Pinnacles' : '85 级终极巅峰首领'
    case 'pinnacle':
      return en ? 'Pinnacle Bosses' : '巅峰首领'
    case 'unique_map':
      return en ? 'Unique Maps' : '传奇地图'
    case 'side_area':
      return minTier >= 14
        ? (en ? 'T14+ Unique Maps / Bosses' : 'T14+ 传奇图 / 机制首领')
        : (en ? 'Side Areas / Mechanic Bosses' : '机制专属区域 / 门票首领')
    case 'non_unique':
      return en ? 'Uncompleted Non-Unique Maps' : '未完成非传奇图鉴地图'
    case 'maven_invitations':
    case 'atlas_mixed':
      return setup.mapPoolLabel || (en ? 'Special Maven Invitations' : '特殊贤主之邀')
    case 'labyrinth':
      return en ? 'Labyrinth' : '帝王迷宫'
    case 'red':
      if (minTier >= 14) return en ? `Rare T${minTier}+ Red Maps` : `T${minTier}+ 稀有红图`
      return en ? 'Rare T11+ Red Maps' : 'T11+ 稀有红图'
    default:
      if (minTier > 1) return `T${minTier}+`
      return pool !== 'any' && setup.mapPoolLabel ? setup.mapPoolLabel : ''
  }
}

const prerequisiteChips = computed(() => {
  const s = props.wave.mapSetup
  if (!s) return []
  const en = isEn.value
  const chips = []

  if (s.influenceId && s.influenceId !== 'any' && s.influenceLabel) {
    chips.push({
      key: 'influence',
      kind: 'influence',
      prefix: en ? 'Influence: ' : '势力：',
      text: s.influenceLabel
    })
  }

  const tierText = resolveMapTierChip(s, en)
  if (tierText) {
    chips.push({
      key: 'tier',
      kind: 'requirement',
      text: tierText
    })
  }

  if (Number(s.minAreaLevel || 0) > 0) {
    chips.push({
      key: 'area-level',
      kind: 'metric',
      text: en ? `Area Lv ≥${s.minAreaLevel}` : `区域等级 ≥${s.minAreaLevel}`
    })
  }

  if (Number(s.minAtlasDrops || 0) > 0) {
    chips.push({
      key: 'atlas-drops',
      kind: 'metric',
      text: en ? `Atlas Drops ≥${s.minAtlasDrops}%` : `异界掉落 ≥${s.minAtlasDrops}%`
    })
  }

  if (Number(s.minExplicitMods || 0) >= 8) {
    chips.push({
      key: 'explicit-mods',
      kind: 'metric',
      text: en ? `Explicit Mods ≥${s.minExplicitMods}` : `外延词缀 ≥${s.minExplicitMods}`
    })
  }

  if (s.rarity === 'rare' && !['t16', 'guardian_conqueror', 'red'].includes(s.mapPool || '')) {
    chips.push({
      key: 'rarity',
      kind: 'requirement',
      text: en ? 'Rare' : '稀有图'
    })
  }

  return chips
})

function isRedundantMapPrefixSegment(segment, setup) {
  const clean = segment.trim()
  if (!clean) return true
  // 仅当该分段纯属对上方已展示硬门槛（T阶/稀有图/异界掉落%）的重复复述时剥离
  const stripped = clean
    .replace(/T\d+(?:\s*[-~+]\s*T?\d+)?/gi, '')
    .replace(/≥\s*\d+%|>=\s*\d+%/g, '')
    .replace(/异界掉落|稀有图|稀有地图|守卫\/征服者图|守卫图|地图/g, '')
    .replace(/Rare|Atlas\s*Drops?|Maps?|Guardian\/Conqueror/gi, '')
    .replace(/[\s/+·,，()（）]+/g, '')
  if (stripped.length === 0) return true
  if (setup?.mapPoolLabel && clean === setup.mapPoolLabel) return true
  return false
}

const prerequisiteNote = computed(() => {
  const s = props.wave.mapSetup
  const raw = String(s?.mapHint || '').trim()
  if (!raw) return ''
  const segments = raw
    .split(/\s*·\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
  if (segments.length <= 1) {
    return isRedundantMapPrefixSegment(raw, s) ? '' : raw
  }
  const filtered = segments.filter((seg, idx) => !(idx === 0 && isRedundantMapPrefixSegment(seg, s)))
  return filtered.join(' · ')
})

const showPrereqNote = computed(() => (
  Boolean(prerequisiteNote.value) && executionActions.value.length === 0
))

const hasPrerequisites = computed(() => (
  prerequisiteChips.value.length > 0 || showPrereqNote.value
))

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

const mapsTooltipText = computed(() => (
  isEn.value
    ? 'Estimated from this wave’s primary targets; “Also progresses” items advance alongside and finish in later waves'
    : '按本波主攻目标估算图数；下方顺带推进项仅同步累计进度，剩余次数由后续波次收尾'
))

const atlasOverlap = computed(() => props.wave.atlasOverlap || null)
const overlapMavenGroups = computed(() => atlasOverlap.value?.mavenGroupIds || [])
const overlapSummaryText = computed(() => String(atlasOverlap.value?.summaryText || '').trim())

const isTargeted = computed(() => (
  props.wave.waveKind === 'targeted' || !props.wave.atlasPlan
))

const mappingSeq = computed(() => (
  props.wave.mappingOrder || props.wave.order
))

const isInitialMappingTree = computed(() => (
  !isTargeted.value && (props.wave.respecFromPrev === null || props.wave.respecFromPrev === undefined)
))

const respecBadgeText = computed(() => {
  if (isTargeted.value || !props.wave.atlasPlan) return ''
  if (isInitialMappingTree.value) {
    return isEn.value ? 'Initial Tree' : '初始异界盘'
  }
  const respec = Number(props.wave.respecFromPrev || 0)
  const reused = Number(props.wave.reusedFromPrev || 0)
  if (isEn.value) {
    return reused > 0 ? `Respec ${respec} pts · Keep ${reused}` : `Respec ${respec} pts`
  }
  return reused > 0 ? `较上波需洗 ${respec} 点 · 复用 ${reused} 点` : `较上波需洗 ${respec} 点`
})

const respecTooltipText = computed(() => {
  if (isInitialMappingTree.value) {
    return isEn.value
      ? 'First mapping wave tree; routed to share paths with the next mapping wave'
      : '首个刷图波次配盘，已预先对齐下一波次公共干道以减少后续洗点'
  }
  const respec = Number(props.wave.respecFromPrev || 0)
  const reused = Number(props.wave.reusedFromPrev || 0)
  return isEn.value
    ? `Unallocate ${respec} nodes from the previous mapping wave while keeping ${reused} shared nodes intact`
    : `相对上一刷图波次需重置 ${respec} 点、保留复用 ${reused} 点公共路径与节点`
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

  &--targeted {
    border-left: 3px solid var(--wave-targeted-accent, rgba(130, 152, 178, 0.58));
    background: var(--wave-targeted-bg, var(--surface-1, var(--bg-primary)));
  }

  &--in-group {
    border: none;
    border-radius: 0;
    border-bottom: 1px solid var(--border-lighter);
    background: transparent;

    &:last-child {
      border-bottom: none;
    }
  }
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
  flex-wrap: wrap;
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
  color: var(--brand-color);
}

.wave-card__kind-tag {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--status-radius, 4px);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.5;

  &--targeted {
    background: var(--wave-targeted-tag-bg, rgba(130, 152, 178, 0.16));
    border: 1px solid var(--wave-targeted-tag-border, rgba(130, 152, 178, 0.34));
    color: var(--wave-targeted-tag-text, #C5D3E3);
  }
}

.wave-card__no-respec {
  flex: 0 0 auto;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.wave-card__zero-respec {
  flex: 0 0 auto;
  padding: 1px 6px;
  border-radius: var(--status-radius, 4px);
  font-size: 11px;
  font-weight: 500;
  color: var(--wave-respec-init-text, #95D475);
  background: var(--wave-respec-init-bg, rgba(103, 194, 58, 0.12));
  border: 1px solid var(--wave-respec-init-border, rgba(103, 194, 58, 0.28));
}

.wave-exec-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.wave-exec-row__line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.wave-exec-label {
  flex: 0 0 auto;
  min-width: 54px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.exec-ref {
  font-family: var(--font-numeric);
  font-size: 11px;
  color: var(--text-secondary);
  opacity: 0.78;
  white-space: nowrap;
}

.setup-item--consumable {
  padding: 2px 7px;
  border-radius: var(--status-radius, 4px);
  background: var(--surface-2, var(--el-fill-color-lighter));
  border: 1px solid var(--border-lighter);
  font-size: 12px;

  &.is-optional {
    border-style: dashed;
    opacity: 0.88;
  }
}

.wave-actions {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 8px 11px;
  border-radius: var(--border-radius-sm);
  background: var(--surface-2, var(--el-fill-color-lighter));
}

.wave-actions__label {
  line-height: 20px;
}

.wave-actions__list {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.wave-actions__item {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--text-primary);

  &::before {
    content: '·';
    flex: 0 0 auto;
    color: var(--brand-color);
    font-weight: 700;
    margin-right: -4px;
  }
}

.wave-actions__text {
  flex: 1 1 auto;
  min-width: 0;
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

  &.has-tooltip {
    cursor: default;
  }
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

.wave-atlas-overlap-note {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 7px;
  border-top: 1px dashed var(--border-lighter);
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-regular);
}

.wave-atlas-overlap-note__tag {
  flex: 0 0 auto;
  font-family: var(--font-numeric);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
}

.wave-atlas-overlap-note__text {
  min-width: 0;
  color: var(--text-regular);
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
  border-radius: 4px;
  transition: color 0.14s ease, opacity 0.14s ease;

  &.is-clickable {
    cursor: pointer;

    &:hover .setup-item__label,
    &.is-active .setup-item__label {
      color: var(--brand-color);
      text-decoration: underline;
      text-underline-offset: 3px;
    }
  }
}

.wave-target-group__actions {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.wave-subitem-wrap {
  display: flex;
  flex-direction: column;
}

.wave-subitem__actions {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.wave-market-btn {
  padding: 2px 8px;
  height: 22px;
  font-size: 11.5px;
  margin-left: 0 !important;
}

.wave-market-link {
  padding: 0 3px;
  height: 22px;
  font-size: 11.5px;
  margin-left: 0 !important;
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

.wave-prereq {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 12px;
  border-radius: var(--border-radius-sm);
  border: 1px solid var(--wave-prereq-border, rgba(217, 161, 74, 0.28));
  border-left: 3px solid var(--wave-prereq-accent, #D9A14A);
  background: var(--wave-prereq-bg, linear-gradient(90deg, rgba(217, 161, 74, 0.13) 0%, rgba(217, 161, 74, 0.05) 100%));
}

.wave-prereq__head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
}

.wave-prereq__badge {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.01em;
  color: var(--wave-prereq-badge, #E7BC72);
  line-height: 20px;
}

.wave-prereq__icon {
  font-size: 14px;
  color: var(--wave-prereq-icon, #E0AB54);
}

.wave-prereq__chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.prereq-chip {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  padding: 2px 8px;
  border-radius: var(--status-radius, 4px);
  font-size: 12px;
  line-height: 1.45;
  white-space: nowrap;

  &--influence {
    background: var(--wave-prereq-inf-bg, rgba(217, 161, 74, 0.22));
    border: 1px solid var(--wave-prereq-inf-border, rgba(231, 188, 114, 0.48));
    color: var(--wave-prereq-inf-text, #F3D192);
    font-weight: 600;
  }

  &--requirement {
    background: var(--wave-prereq-req-bg, rgba(255, 255, 255, 0.06));
    border: 1px solid var(--wave-prereq-req-border, rgba(217, 161, 74, 0.30));
    color: var(--wave-prereq-req-text, #F2EFE8);
    font-weight: 600;
  }

  &--metric {
    background: var(--wave-prereq-metric-bg, rgba(217, 161, 74, 0.14));
    border: 1px solid var(--wave-prereq-metric-border, rgba(217, 161, 74, 0.40));
    color: var(--wave-prereq-metric-text, #F2CC85);
    font-family: var(--font-numeric);
    font-variant-numeric: tabular-nums;
    font-weight: 600;
  }
}

.prereq-chip__prefix {
  font-weight: 500;
  opacity: 0.9;
}

.prereq-chip__strong {
  font-weight: 700;
  color: var(--wave-prereq-inf-strong, #FCE6B8);
}

.wave-prereq__note {
  margin: 0;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.5;
  color: var(--wave-prereq-note, #E7E1D5);
  word-break: break-word;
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

.wave-atlas__respec {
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

<style lang="less">
html.app-light-theme .wave-card {
  --wave-prereq-border: rgba(180, 116, 20, 0.28);
  --wave-prereq-accent: #C4811A;
  --wave-prereq-bg: linear-gradient(90deg, rgba(217, 148, 36, 0.12) 0%, rgba(217, 148, 36, 0.04) 100%);
  --wave-prereq-badge: #8F5608;
  --wave-prereq-icon: #B46E0D;
  --wave-prereq-inf-bg: rgba(196, 129, 26, 0.16);
  --wave-prereq-inf-border: rgba(168, 102, 12, 0.38);
  --wave-prereq-inf-text: #6E3F04;
  --wave-prereq-inf-strong: #593200;
  --wave-prereq-req-bg: rgba(255, 255, 255, 0.85);
  --wave-prereq-req-border: rgba(168, 102, 12, 0.28);
  --wave-prereq-req-text: #2B2418;
  --wave-prereq-metric-bg: rgba(196, 129, 26, 0.13);
  --wave-prereq-metric-border: rgba(168, 102, 12, 0.34);
  --wave-prereq-metric-text: #7C4806;
  --wave-prereq-note: #3A3022;
  --wave-targeted-accent: #7A91AD;
  --wave-targeted-bg: var(--surface-1, var(--bg-primary));
  --wave-targeted-tag-bg: rgba(71, 98, 130, 0.10);
  --wave-targeted-tag-border: rgba(71, 98, 130, 0.28);
  --wave-targeted-tag-text: #3A516B;
  --wave-respec-bg: rgba(180, 116, 20, 0.11);
  --wave-respec-border: rgba(168, 102, 12, 0.32);
  --wave-respec-text: #7A4806;
  --wave-respec-init-bg: rgba(46, 139, 55, 0.10);
  --wave-respec-init-border: rgba(46, 139, 55, 0.28);
  --wave-respec-init-text: #276B2E;
}
</style>
