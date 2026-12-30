<template>
  <section
    class="atlas-panel"
    :class="{
      'is-compact': compact,
      'is-summary': isSummaryMode,
      'is-embedded': isEmbeddedMode
    }"
    :aria-label="isEn ? 'Atlas points breakdown and Maven invitations' : '异界点数明细与贤主之邀缺图查价'"
  >
    <!-- 顶部单行紧凑 5 类点数条 + 读日志 + 折叠展开开关（embedded 模式绝不重复渲染） -->
    <div v-if="!isEmbeddedMode" class="atlas-bar">
      <div class="atlas-bar__pills">
        <span v-if="isSummaryMode" class="atlas-summary-tag">
          <span class="atlas-summary-tag__idx">#33</span>
          <span>{{ isEn ? 'Atlas' : '异界圆满' }}</span>
          <strong class="atlas-summary-tag__pts">{{ summaryTotalText }}</strong>
        </span>

        <template v-if="hasData">
          <el-popover
            v-for="cat in categoryItems"
            :key="cat.key"
            placement="bottom"
            :width="180"
            trigger="click"
          >
            <template #reference>
              <button
                type="button"
                class="atlas-pill"
                :class="{
                  'is-missing': cat.current < cat.max,
                  'is-done': cat.current >= cat.max
                }"
                :title="isEn ? 'Click to adjust manually' : '点击可手动微调点数'"
              >
                <span class="atlas-pill__label">{{ isEn ? cat.labelEn : cat.labelCn }}</span>
                <strong class="atlas-pill__val">{{ cat.current }}/{{ cat.max }}</strong>
              </button>
            </template>
            <div class="atlas-pill-editor">
              <div class="atlas-pill-editor__title">{{ isEn ? cat.fullLabelEn : cat.fullLabelCn }}</div>
              <el-input-number
                :model-value="cat.current"
                size="small"
                :min="0"
                :max="cat.max"
                :step="1"
                controls-position="right"
                @update:model-value="(val) => store.setAtlasCategoryCurrent(cat.key, val)"
              />
            </div>
          </el-popover>
        </template>
        <span v-else class="atlas-bar__empty">
          {{ isGameConnected
            ? (isEn ? 'Click Refresh to load /atlaspassives' : '点右侧刷新 /atlaspassives 明细')
            : (isEn ? 'Copy /atlaspassives to sync breakdown' : '复制 /atlaspassives 到游戏自动同步明细') }}
        </span>
      </div>

      <div class="atlas-bar__ops">
        <el-tooltip
          v-if="store.atlasProgressNeedsRefresh"
          :content="staleBadgeTooltip"
          placement="top"
          :show-after="180"
        >
          <span class="atlas-status-badge atlas-status-badge--stale">
            {{ isEn ? 'New pts' : '待刷新' }}
          </span>
        </el-tooltip>

        <el-tooltip
          v-if="snapshotTimeLabel"
          :content="snapshotTimeTooltip"
          placement="top"
          :show-after="180"
        >
          <span class="atlas-status-badge atlas-status-badge--time">
            {{ isEn ? `Log ${snapshotTimeLabel}` : `日志 ${snapshotTimeLabel}` }}
          </span>
        </el-tooltip>

        <el-tooltip :content="primaryActionTooltip" placement="top" :show-after="220">
          <el-button
            size="small"
            :type="isGameConnected && store.atlasProgressNeedsRefresh ? 'warning' : ''"
            plain
            class="atlas-op-btn"
            :loading="isGameConnected && store.refreshingAtlasPassives"
            @click="handlePrimaryAtlasAction"
          >
            {{ primaryActionLabel }}
          </el-button>
        </el-tooltip>
        <el-button
          size="small"
          :type="incompleteGroupCount > 0 ? 'primary' : ''"
          plain
          class="atlas-op-btn atlas-op-btn--toggle"
          @click="mavenExpanded = !mavenExpanded"
        >
          <span>{{ toggleMavenButtonLabel }}</span>
          <el-icon class="atlas-caret" :class="{ 'is-open': mavenExpanded }"><ArrowRight /></el-icon>
        </el-button>
      </div>
    </div>

    <!-- 波次内嵌模式紧凑标题行 -->
    <div v-if="isEmbeddedMode && visibleMavenGroups.length > 0" class="atlas-embedded-head">
      <div class="atlas-embedded-head__left">
        <span class="atlas-embedded-head__tag">#33</span>
        <span class="atlas-embedded-head__title">
          {{ isEn ? 'Maven Witness Overlap' : '贤主之邀同步见证' }}
        </span>
        <span v-if="extraNote" class="atlas-embedded-head__extra">{{ extraNote }}</span>
      </div>
      <span v-if="showKiracReminder" class="atlas-embedded-head__kirac">
        {{ isEn
          ? 'Claim free invitation from Kirac in Hideout once witnessed (+2 pts)'
          : '集齐本组见证后找藏身处奇拉克免费领邀约（+2 点）' }}
      </span>
    </div>

    <!-- 贤主之邀分组列表：embedded 模式直接展示本波重叠组，full/summary 模式按需折叠展示全 6 组 -->
    <div
      v-if="isEmbeddedMode ? visibleMavenGroups.length > 0 : mavenExpanded"
      class="maven-drawer"
      :class="{ 'is-embedded': isEmbeddedMode }"
    >
      <div v-if="!isEmbeddedMode" class="maven-drawer__summary">
        <span class="maven-drawer__meta">
          {{ isEn
            ? `The Atlas ${atlasMaven.current}/${atlasMaven.max} · Special Invitations: ${completedGroupCount}/6 done · Claim free from Kirac in Hideout (+2 pts)`
            : `异界图鉴多轮 ${atlasMaven.current}/${atlasMaven.max} · 特殊邀约 ${completedGroupCount}/6 组已完成 · 集齐见证后找藏身处奇拉克免费领邀约（+2 点）` }}
        </span>
      </div>

      <div class="maven-groups">
        <div
          v-for="group in visibleMavenGroups"
          :key="group.id"
          class="maven-group"
          :class="{ 'is-done': isGroupCompleted(group.id) }"
        >
          <div class="maven-group__head" @click="toggleGroupOpen(group.id)">
            <el-checkbox
              size="small"
              :model-value="isGroupCompleted(group.id)"
              @click.stop
              @update:model-value="(val) => handleToggleGroup(group.id, Boolean(val))"
            />
            <span class="maven-group__name">{{ isEn ? group.shortNameEn : group.shortNameCn }}</span>
            <span class="maven-group__pts">+{{ group.points }}{{ isEn ? 'pt' : '点' }}</span>
            <span class="maven-group__count" :class="{ 'is-done': isGroupCompleted(group.id) }">
              {{ isGroupCompleted(group.id)
                ? (isEn ? 'Done' : '已完成')
                : (isEn
                  ? `${witnessedCount(group)}/${group.targets.length} witnessed`
                  : `已见证 ${witnessedCount(group)}/${group.targets.length}`) }}
            </span>

            <div class="maven-group__actions" @click.stop>
              <el-button
                v-if="!isGroupCompleted(group.id) && missingCount(group) > 0"
                size="small"
                type="primary"
                plain
                class="maven-act-btn"
                :loading="isQueryLoading(groupQueryKey(group.id))"
                @click="handleCheckGroupMissing(group)"
              >
                {{ isEn ? `Price ${missingCount(group)} missing` : `查缺图 (${missingCount(group)})` }}
              </el-button>
              <el-icon class="maven-group__chevron" :class="{ 'is-open': isGroupOpen(group.id) }">
                <ArrowRight />
              </el-icon>
            </div>
          </div>

          <!-- 组级「查缺图」结果面板（直接复用 ChallengeMarketResultPanel，支持去藏身处） -->
          <ChallengeMarketResultPanel
            v-if="store.isMarketPanelOpen(groupQueryKey(group.id))"
            :query-key="groupQueryKey(group.id)"
            strategy-id="maven_invitation_missing"
            :title="isEn ? `${group.shortNameEn} · Missing Maps` : `${group.nameCn} · 缺图查价`"
            compact
            @open-login="emit('open-login')"
          />

          <!-- 展开单组后的 3~5 个见证目标 -->
          <div v-if="isGroupOpen(group.id)" class="maven-targets">
            <p v-if="group.id === 'remembered' || group.id === 'feared' || group.id === 'formed'" class="maven-targets__tip">
              {{ isEn ? group.tipEn : group.tipCn }}
            </p>

            <div
              v-for="target in group.targets"
              :key="target.id"
              class="maven-target-wrap"
            >
              <div
                class="maven-target"
                :class="{ 'is-witnessed': isTargetWitnessed(group.id, target.id) }"
              >
                <el-checkbox
                  size="small"
                  :disabled="isGroupCompleted(group.id)"
                  :model-value="isTargetWitnessed(group.id, target.id)"
                  @update:model-value="(val) => store.toggleMavenTargetWitnessed(target.id, Boolean(val))"
                />
                <span class="maven-target__name">{{ isEn ? target.nameEn : target.nameCn }}</span>
                <span v-if="target.hintCn || target.hintEn" class="maven-target__hint">
                  {{ isEn ? target.hintEn : target.hintCn }}
                </span>

                <div v-if="!isTargetWitnessed(group.id, target.id)" class="maven-target__ops">
                  <el-button
                    size="small"
                    link
                    type="primary"
                    class="maven-row-link"
                    :loading="isQueryLoading(targetQueryKey(group.id, target.id))"
                    @click="handleCheckSingleTarget(group, target)"
                  >
                    {{ isEn ? 'Price' : '查价' }}
                  </el-button>
                  <el-button
                    v-if="hasDirectTrade(target)"
                    size="small"
                    link
                    class="maven-row-link"
                    @click="handleOpenDirectTarget(target)"
                  >
                    {{ isEn ? 'Trade ↗' : '市集 ↗' }}
                  </el-button>
                </div>
              </div>

              <ChallengeMarketResultPanel
                v-if="store.isMarketPanelOpen(targetQueryKey(group.id, target.id))"
                :query-key="targetQueryKey(group.id, target.id)"
                :strategy-id="target.marketSpecId ? '' : 'maven_invitation_missing'"
                :spec-id="target.marketSpecId || ''"
                :title="isEn ? target.nameEn : target.nameCn"
                compact
                @open-login="emit('open-login')"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { ArrowRight } from '@element-plus/icons-vue'
import { MAVEN_INVITATION_GROUPS } from '../../../../shared/challengeMarketSpecs.js'
import { useChallengesStore } from '@/stores/challenges.js'
import { useSettingsStore } from '@/domains/settings/settingsStore.js'
import ChallengeMarketResultPanel from './ChallengeMarketResultPanel.vue'

const props = defineProps({
  scope: {
    type: String,
    default: 'wave'
  },
  mode: {
    type: String,
    default: 'full'
  },
  filterGroupIds: {
    type: Array,
    default: null
  },
  showKiracReminder: {
    type: Boolean,
    default: true
  },
  extraNote: {
    type: String,
    default: ''
  },
  challengeCurrent: {
    type: Number,
    default: null
  },
  challengeTarget: {
    type: Number,
    default: 150
  },
  compact: {
    type: Boolean,
    default: false
  },
  defaultExpanded: {
    type: Boolean,
    default: false
  }
})

const emit = defineEmits(['open-login'])

const store = useChallengesStore()
const settingsStore = useSettingsStore()
const isEn = computed(() => store.lang === 'en')
const isSummaryMode = computed(() => props.mode === 'summary')
const isEmbeddedMode = computed(() => props.mode === 'embedded')
const mavenExpanded = ref(Boolean(props.defaultExpanded))
const openGroups = ref({})

const hasData = computed(() => Boolean(store.atlasProgress?.hasData))
const atlasMaven = computed(() => store.atlasProgress?.atlasMavenPoints || { current: 0, max: 5 })

const visibleMavenGroups = computed(() => {
  if (Array.isArray(props.filterGroupIds) && props.filterGroupIds.length > 0) {
    const byId = new Map(MAVEN_INVITATION_GROUPS.map((g) => [g.id, g]))
    return props.filterGroupIds.map((id) => byId.get(id)).filter(Boolean)
  }
  return MAVEN_INVITATION_GROUPS
})

const summaryTotalText = computed(() => {
  const target = Number(props.challengeTarget) || 150
  const fromLog = hasData.value && Number.isFinite(Number(store.atlasProgress?.totalPoints))
    ? Number(store.atlasProgress.totalPoints)
    : null
  const fromCh = Number.isFinite(Number(props.challengeCurrent)) ? Number(props.challengeCurrent) : null
  const cur = Math.max(fromLog ?? 0, fromCh ?? 0)
  return `${cur}/${target}`
})

const toggleMavenButtonLabel = computed(() => {
  if (isSummaryMode.value) {
    if (isEn.value) {
      return incompleteGroupCount.value > 0 ? `6 Groups (${incompleteGroupCount.value} left)` : '6 Groups (Done)'
    }
    return incompleteGroupCount.value > 0 ? `6 组邀约 (差 ${incompleteGroupCount.value})` : '6 组邀约 (已满)'
  }
  if (isEn.value) {
    return `Maven Missing (${incompleteGroupCount.value} left)`
  }
  return incompleteGroupCount.value > 0
    ? `贤主之邀缺图查价 (差 ${incompleteGroupCount.value} 组)`
    : '贤主之邀明细 (已全满)'
})

const isGameConnected = computed(() => {
  if (settingsStore.gameDiagnosticReason === 'server-mismatch' || settingsStore.poe2Detected) {
    return false
  }
  return Boolean(
    settingsStore.gameForeground
    || settingsStore.dpiDetectionStatus === 'success'
    || settingsStore.gameDisplayMode
    || ['in-game', 'loading'].includes(store.atlasClientGameState)
  )
})

const snapshotTimeLabel = computed(() => {
  const raw = String(store.atlasProgress?.logTime || '').trim()
  if (!raw) return ''
  const m = raw.match(/\b(\d{2}:\d{2}):\d{2}\b/)
  return m ? m[1] : raw.slice(-5)
})

const snapshotTimeTooltip = computed(() => {
  const raw = String(store.atlasProgress?.logTime || '').trim()
  if (!raw) return ''
  return isEn.value
    ? `Latest /atlaspassives snapshot: ${raw}`
    : `最近一次 /atlaspassives 日志时间：${raw}`
})

const staleBadgeTooltip = computed(() => {
  const reasons = []
  if (store.hasSyncedPointsAhead) {
    reasons.push(
      isEn.value
        ? `Official #33 synced ${store.syncedAtlasPoints} pts > log ${store.atlasLogTotalPoints} pts`
        : `官网 #33 已同步 ${store.syncedAtlasPoints} 点，高于日志快照 ${store.atlasLogTotalPoints} 点`
    )
  }
  if (store.hasPendingAtlasAward) {
    const pts = store.atlasPassivesAward?.pendingAwardPoints || 0
    reasons.push(
      isEn.value
        ? `Client.txt detected +${pts} newly awarded Atlas point(s)`
        : `日志监测到新获得 +${pts} 点异界天赋点`
    )
  }
  const suffix = isEn.value
    ? 'Refresh /atlaspassives to get exact breakdown.'
    : '请刷新 /atlaspassives 获取准确明细。'
  return reasons.length > 0 ? `${reasons.join('；')}；${suffix}` : suffix
})

const primaryActionLabel = computed(() => {
  if (!isGameConnected.value) {
    return isEn.value ? 'Copy /atlaspassives' : '复制 /atlaspassives'
  }
  if (store.refreshingAtlasPassives) {
    return isEn.value ? 'Refreshing...' : '刷新中...'
  }
  return isEn.value ? 'Refresh Details' : '刷新明细'
})

const primaryActionTooltip = computed(() => {
  if (!isGameConnected.value) {
    return isEn.value
      ? 'Game is not connected. Click to copy /atlaspassives, then paste and press Enter in game chat to auto-sync.'
      : '游戏未连接：点击复制 /atlaspassives，切回游戏聊天框粘贴回车后将自动同步'
  }
  return isEn.value
    ? 'Focus game window, send /atlaspassives in chat, and read back the latest 5 categories & 6 Maven invitations.'
    : '自动切换到游戏窗口并发送 /atlaspassives，实时回读最新 5 大类点数与 6 组贤主之邀进度'
})

const categoryItems = computed(() => {
  const cats = store.atlasProgress?.categories || {}
  return [
    {
      key: 'atlasObjectives',
      labelCn: '图鉴',
      labelEn: 'Atlas',
      fullLabelCn: '异界图鉴目标',
      fullLabelEn: 'Atlas Bonus Objectives',
      current: cats.atlasObjectives?.current ?? 0,
      max: cats.atlasObjectives?.max ?? 100
    },
    {
      key: 'uniqueMaps',
      labelCn: '传奇',
      labelEn: 'Unique',
      fullLabelCn: '传奇地图',
      fullLabelEn: 'Unique Maps',
      current: cats.uniqueMaps?.current ?? 0,
      max: cats.uniqueMaps?.max ?? 10
    },
    {
      key: 'nightmareMaps',
      labelCn: '梦魇',
      labelEn: 'Nightmare',
      fullLabelCn: '梦魇地图',
      fullLabelEn: 'Nightmare Maps',
      current: cats.nightmareMaps?.current ?? 0,
      max: cats.nightmareMaps?.max ?? 5
    },
    {
      key: 'mavenInvitations',
      labelCn: '贤主',
      labelEn: 'Maven',
      fullLabelCn: '贤主之邀',
      fullLabelEn: "Maven's Invitations",
      current: cats.mavenInvitations?.current ?? 0,
      max: cats.mavenInvitations?.max ?? 17
    },
    {
      key: 'eldritchBosses',
      labelCn: '古神',
      labelEn: 'Pinnacle',
      fullLabelCn: '古神最终首领',
      fullLabelEn: 'Eldritch & Pinnacle Bosses',
      current: cats.eldritchBosses?.current ?? 0,
      max: cats.eldritchBosses?.max ?? 18
    }
  ]
})

function isGroupCompleted(groupId) {
  return Boolean(store.atlasProgress?.completedMavenGroups?.[groupId])
}

const completedGroupCount = computed(() => (
  MAVEN_INVITATION_GROUPS.filter((g) => isGroupCompleted(g.id)).length
))

const incompleteGroupCount = computed(() => (
  MAVEN_INVITATION_GROUPS.length - completedGroupCount.value
))

function isTargetWitnessed(groupId, targetId) {
  if (isGroupCompleted(groupId)) return true
  return Boolean(store.atlasProgress?.witnessedMavenTargets?.[targetId])
}

function witnessedCount(group) {
  return group.targets.filter((t) => isTargetWitnessed(group.id, t.id)).length
}

function missingCount(group) {
  return group.targets.length - witnessedCount(group)
}

function isGroupOpen(groupId) {
  return Boolean(openGroups.value[groupId])
}

function toggleGroupOpen(groupId) {
  openGroups.value = {
    ...openGroups.value,
    [groupId]: !openGroups.value[groupId]
  }
}

function handleToggleGroup(groupId, done) {
  store.toggleMavenGroupCompleted(groupId, done)
  if (done && openGroups.value[groupId]) {
    openGroups.value = { ...openGroups.value, [groupId]: false }
  }
}

function groupQueryKey(groupId) {
  return `${props.scope}:maven:${groupId}`
}

function targetQueryKey(groupId, targetId) {
  return `${props.scope}:maven:${groupId}:${targetId}`
}

function isQueryLoading(queryKey) {
  return store.getMarketEntry(queryKey)?.status === 'loading'
}

function hasDirectTrade(target) {
  if (target.marketSpecId) return true
  if (Array.isArray(target.tickets) && target.tickets.length === 1) return true
  return false
}

async function handleCopyCommand() {
  const copied = await store.copyAtlasPassivesCommand()
  if (copied) {
    ElMessage.success(
      isEn.value
        ? 'Copied /atlaspassives — paste and press Enter in game chat to auto-sync.'
        : '已复制，切回游戏聊天框粘贴回车后将自动同步'
    )
  } else {
    ElMessage.warning(isEn.value ? 'Failed to copy /atlaspassives' : '复制 /atlaspassives 失败')
  }
}

async function handlePrimaryAtlasAction() {
  if (!isGameConnected.value) {
    await handleCopyCommand()
    return
  }
  const res = await store.refreshAtlasPassives()
  if (res?.ok && res.data) {
    if (res.stale) {
      ElMessage.info(
        res.message || (isEn.value
          ? 'Log snapshot is older than current progress; existing data preserved.'
          : '日志快照早于当前进度，已保留现有进度与勾选')
      )
      return
    }
    const d = res.data
    const maven = d.categories?.mavenInvitations
    ElMessage.success(
      isEn.value
        ? `Refreshed /atlaspassives: ${d.totalPoints}/${d.maxTotalPoints || 150} pts (Maven ${maven?.current ?? 0}/${maven?.max ?? 17})`
        : `已刷新 /atlaspassives：共 ${d.totalPoints}/${d.maxTotalPoints || 150} 点（贤主之邀 ${maven?.current ?? 0}/${maven?.max ?? 17}）`
    )
    return
  }
  if (res?.fallbackCopy && res?.copied) {
    ElMessage.info(
      isEn.value
        ? 'Game not running — copied /atlaspassives. Paste and press Enter in game chat to auto-sync.'
        : '未检测到运行中的游戏，已复制 /atlaspassives，进入游戏聊天框粘贴回车后将自动同步'
    )
    return
  }
  ElMessage.warning(
    res?.message || (isEn.value
      ? 'Failed to refresh /atlaspassives. Make sure you are in-game and try again.'
      : '刷新 /atlaspassives 未成功，请确认角色已进入游戏画面后重试')
  )
}

function handleCheckGroupMissing(group) {
  void store.queryMavenGroupMissing(group.id, {
    queryKey: groupQueryKey(group.id)
  })
}

function handleCheckSingleTarget(group, target) {
  const qk = targetQueryKey(group.id, target.id)
  if (target.marketSpecId) {
    void store.runMarketQuery({
      specId: target.marketSpecId,
      queryKey: qk
    })
    return
  }
  void store.queryMavenGroupMissing(group.id, {
    missingTargetIds: [target.id],
    queryKey: qk
  })
}

function handleOpenDirectTarget(target) {
  if (target.marketSpecId) {
    void store.openDirectTrade({ specId: target.marketSpecId })
    return
  }
  if (Array.isArray(target.tickets) && target.tickets.length === 1) {
    const tk = target.tickets[0]
    const isUniqueMap = tk.tradeFilter?.kind === 'unique_map'
    void store.openDirectTrade({
      spec: {
        nameCn: isUniqueMap ? tk.nameCn : undefined,
        nameEn: isUniqueMap ? tk.nameEn : undefined,
        typeCn: isUniqueMap ? undefined : tk.nameCn,
        typeEn: isUniqueMap ? undefined : tk.nameEn,
        rarity: isUniqueMap ? 'unique' : undefined,
        category: tk.category || 'map'
      }
    })
  }
}
</script>

<style scoped lang="less">
.atlas-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px 11px;
  border-radius: var(--border-radius-sm);
  background: var(--surface-2, var(--el-fill-color-lighter));
  border: 1px solid var(--border-lighter);

  &.is-compact {
    margin-top: 8px;
    padding: 8px 10px;
    background: var(--surface-1, var(--bg-primary));
  }

  &.is-summary {
    flex: 0 0 auto;
    padding: 7px 11px;
    background: var(--surface-1, var(--bg-primary));
    border: 1px solid var(--border-base);
    border-radius: var(--border-radius-md);
  }

  &.is-embedded {
    gap: 6px;
    padding: 8px 0 0;
    background: transparent;
    border: none;
    border-top: 1px dashed var(--border-lighter);
    border-radius: 0;
  }
}

.atlas-summary-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  margin-right: 2px;
}

.atlas-summary-tag__idx {
  font-family: var(--font-numeric);
  font-size: 11px;
  color: var(--text-secondary);
}

.atlas-summary-tag__pts {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  color: var(--brand-color);
}

.atlas-embedded-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  flex-wrap: wrap;
}

.atlas-embedded-head__left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.atlas-embedded-head__tag {
  font-family: var(--font-numeric);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
}

.atlas-embedded-head__title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.atlas-embedded-head__extra {
  font-size: 11px;
  color: var(--text-secondary);
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-1, var(--bg-primary));
}

.atlas-embedded-head__kirac {
  font-size: 11px;
  color: var(--text-secondary);
}

.atlas-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.atlas-bar__pills {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
  flex: 1 1 auto;
}

.atlas-bar__empty {
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-secondary);
}

.atlas-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
  color: var(--text-regular);
  font-size: 11px;
  line-height: 1.4;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;

  &:hover {
    border-color: var(--brand-color);
  }

  &.is-done {
    color: var(--text-secondary);
    opacity: 0.85;
  }

  &.is-missing {
    border-color: color-mix(in srgb, var(--warning-color, #d97706) 55%, var(--border-base));
    background: color-mix(in srgb, var(--warning-color, #d97706) 11%, var(--surface-1, var(--bg-primary)));
    color: var(--text-primary);

    .atlas-pill__val {
      color: var(--warning-color, #d97706);
    }
  }
}

.atlas-pill__label {
  font-weight: 500;
}

.atlas-pill__val {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.atlas-pill-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.atlas-pill-editor__title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.atlas-bar__ops {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  flex: 0 0 auto;
}

.atlas-status-badge {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  cursor: default;
  font-variant-numeric: tabular-nums;
}

.atlas-status-badge--time {
  color: var(--text-secondary);
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-lighter);
}

.atlas-status-badge--stale {
  color: var(--warning-color, #d97706);
  background: color-mix(in srgb, var(--warning-color, #d97706) 12%, var(--surface-1, var(--bg-primary)));
  border: 1px solid color-mix(in srgb, var(--warning-color, #d97706) 45%, var(--border-base));
  font-weight: 500;
}

.atlas-op-btn {
  height: 24px;
  padding: 0 8px;
  font-size: 11px;
}

.atlas-op-btn--toggle {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.atlas-caret {
  font-size: 11px;
  transition: transform 0.15s ease;

  &.is-open {
    transform: rotate(90deg);
  }
}

.maven-drawer {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px dashed var(--border-base);

  &.is-embedded {
    padding-top: 0;
    border-top: none;
  }
}

.maven-drawer__summary {
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-secondary);
}

.maven-groups {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.maven-group {
  border-radius: var(--border-radius-sm);
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-lighter);
  padding: 5px 8px;

  &.is-done {
    opacity: 0.68;

    .maven-group__name {
      text-decoration: line-through;
      color: var(--text-secondary);
    }
  }
}

.maven-group__head {
  display: flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
  min-height: 24px;
}

.maven-group__name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.maven-group__pts {
  font-family: var(--font-numeric);
  font-size: 11px;
  color: var(--text-secondary);
}

.maven-group__count {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  color: var(--warning-color, #d97706);

  &.is-done {
    color: var(--success-color);
  }
}

.maven-group__actions {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.maven-act-btn {
  height: 22px;
  padding: 0 7px;
  font-size: 11px;
}

.maven-group__chevron {
  font-size: 11px;
  color: var(--text-secondary);
  transition: transform 0.15s ease;

  &.is-open {
    transform: rotate(90deg);
    color: var(--text-primary);
  }
}

.maven-targets {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--border-lighter);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.maven-targets__tip {
  margin: 0 0 4px;
  padding: 4px 8px;
  border-radius: var(--border-radius-sm);
  background: color-mix(in srgb, var(--warning-color, #d97706) 9%, transparent);
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-regular);
}

.maven-target-wrap {
  display: flex;
  flex-direction: column;
}

.maven-target {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 24px;
  padding: 1px 2px;
  font-size: 12px;

  &.is-witnessed {
    .maven-target__name {
      color: var(--text-secondary);
      text-decoration: line-through;
    }
  }
}

.maven-target__name {
  color: var(--text-primary);
  font-weight: 500;
}

.maven-target__hint {
  font-size: 11px;
  color: var(--text-secondary);
}

.maven-target__ops {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.maven-row-link {
  padding: 0 2px;
  height: auto;
  font-size: 11px;
}
</style>
