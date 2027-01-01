<template>
  <PrimaryPageShell
    class="challenges-page"
    scroll="locked"
    help-page-id="challenges"
    help-title="赛季挑战帮助"
  >
    <template #toolbar>
      <div class="challenges-toolbar">
        <div class="challenges-toolbar__left">
          <span class="season-tag">{{ seasonTitle }}</span>
          <span class="progress-ratio">
            <strong>{{ store.summary.completedChallenges }}</strong>
            <span>/ {{ store.summary.totalChallenges }}</span>
          </span>
          <el-progress
            :percentage="completionPercent"
            :stroke-width="5"
            :show-text="false"
            class="progress-bar"
          />
          <span v-if="syncedTimeLabel" class="sync-time">
            {{ isEn ? `Synced ${syncedTimeLabel}` : `同步于 ${syncedTimeLabel}` }}
          </span>
        </div>

        <div class="challenges-toolbar__right">
          <div class="budget-control">
            <span class="budget-control__label">{{ isEn ? 'Atlas pts' : '异界点数' }}</span>
            <el-tooltip :content="budgetTooltip" placement="bottom">
              <el-input-number
                :model-value="store.effectiveAtlasBudget"
                size="small"
                :min="20"
                :max="150"
                :step="5"
                controls-position="right"
                class="budget-control__input"
                @update:model-value="handleBudgetChange"
              />
            </el-tooltip>
          </div>

          <ChallengePreferencePopover />

          <el-tooltip
            :content="isEn
              ? 'Recalculate wave order, wave targets, and Atlas boards from current remaining progress & preferences (requires confirmation)'
              : '按当前剩余挑战与玩法偏好重新计算波次顺序、波次内容与异界天赋盘（需二次确认）'"
            placement="bottom"
            :show-after="200"
          >
            <el-button
              size="small"
              class="replan-btn"
              @click="handleReplanOrder"
            >
              {{ isEn ? 'Re-order' : '重排顺序' }}
            </el-button>
          </el-tooltip>

          <el-button
            type="primary"
            size="small"
            class="sync-btn"
            :loading="store.syncing"
            @click="handleSync"
          >
            {{ syncButtonText }}
          </el-button>
        </div>
      </div>
    </template>

    <div class="challenges-body">
      <el-alert
        v-if="store.needsLoginPrompt"
        type="warning"
        show-icon
        :closable="true"
        class="challenges-alert"
        @close="store.needsLoginPrompt = false"
      >
        <template #title>
          <div class="login-prompt-row">
            <span>{{ store.syncError || (isEn ? 'Please log in to your official account first.' : '尚未登录当前区服官网账号，登录即可一键自动同步（未登录也可直接手动勾选）。') }}</span>
            <el-button type="primary" size="small" plain @click="handleOpenWebLogin">
              {{ isEn ? 'Log In' : '登录官网' }}
            </el-button>
          </div>
        </template>
      </el-alert>

      <el-alert
        v-else-if="store.syncError"
        :title="store.syncError"
        type="error"
        show-icon
        :closable="true"
        class="challenges-alert"
        @close="store.syncError = ''"
      />

      <div v-if="store.loadError" class="challenges-loading">
        <el-alert :title="store.loadError" type="error" :closable="false" show-icon />
        <el-button type="primary" size="small" @click="store.ensureLoaded()">重试加载</el-button>
      </div>

      <div v-else class="challenges-split">
        <!-- 左栏（40%）：40 项挑战进度管理 -->
        <div class="challenges-split__left">
          <ChallengeProgressList @open-login="handleOpenWebLogin" />
        </div>

        <!-- 右栏（60%）：从易到难动态跟跑指引 -->
        <section class="challenges-split__right" aria-label="从易到难动态跟跑指引">
          <template v-if="store.summary.remainingChallenges > 0">
            <div class="guide-summary">
              <span class="guide-summary__item">
                {{ isEn ? `${store.summary.remainingChallenges} remaining` : `剩余 ${store.summary.remainingChallenges} 项` }}
              </span>
              <template v-if="store.summary.mappingWaveCount > 0">
                <span class="guide-summary__sep">·</span>
                <span class="guide-summary__item">
                  {{ isEn
                    ? `${store.summary.boardGroupCount || 1} Atlas boards (${store.summary.mappingWaveCount} waves)`
                    : `${store.summary.boardGroupCount || 1} 套天赋方案（${store.summary.mappingWaveCount} 个刷图波次）` }}
                </span>
              </template>
              <template v-if="store.summary.targetedWaveCount > 0">
                <span class="guide-summary__sep">·</span>
                <span class="guide-summary__item">
                  {{ isEn ? `${store.summary.targetedWaveCount} targeted map/boss groups` : `${store.summary.targetedWaveCount} 组特定地图/首领` }}
                </span>
              </template>
              <template v-if="store.summary.mappingWaveCount === 0 && store.summary.targetedWaveCount === 0">
                <span class="guide-summary__sep">·</span>
                <span class="guide-summary__item">
                  {{ isEn ? `${stageCount} stages` : `规划 ${stageCount} 个阶段` }}
                </span>
              </template>
              <template v-if="store.summary.estimatedTotalMaps > 0">
                <span class="guide-summary__sep">·</span>
                <span class="guide-summary__item">
                  {{ isEn ? `~${store.summary.estimatedTotalMaps} maps total` : `预计合刷约 ${store.summary.estimatedTotalMaps} 图` }}
                </span>
              </template>
              <template v-if="store.summary.savedMaps > 0">
                <span class="guide-summary__sep">·</span>
                <span class="guide-summary__saved">
                  {{ isEn ? `Saves ~${store.summary.savedMaps} maps vs solo` : `较单刷约省 ${store.summary.savedMaps} 图` }}
                </span>
              </template>
              <template v-if="store.summary.totalRespecPoints > 0">
                <span class="guide-summary__sep">·</span>
                <el-tooltip
                  :content="isEn
                    ? 'Estimated total Atlas respec points across consecutive mapping waves (auto-ordered for route & influence reuse)'
                    : '连续刷图波次间预计总洗点数（已按相邻异界天赋路线相似与势力连续性自动优化）'"
                  placement="bottom"
                  :show-after="180"
                >
                  <span class="guide-summary__respec">
                    {{ isEn ? `~${store.summary.totalRespecPoints} respec pts` : `预计总洗点 ${store.summary.totalRespecPoints} 点` }}
                  </span>
                </el-tooltip>
              </template>
            </div>

            <ChallengeAtlasProgressPanel
              v-if="showAtlasSummaryBar"
              mode="summary"
              scope="top-summary"
              :challenge-current="ch33?.current ?? null"
              :challenge-target="ch33?.target ?? 150"
              @open-login="handleOpenWebLogin"
            />

            <div class="guide-cards">
              <ChallengeQuickStepList
                :steps="store.quickSteps"
                @toggle-sub="handleToggleSub"
                @toggle-challenge="handleToggleChallenge"
                @open-login="handleOpenWebLogin"
              />

              <ChallengeQuickStepList
                v-if="store.uncoveredTargets.length > 0"
                :steps="store.uncoveredTargets"
                scope="residual"
                variant="residual"
                @toggle-sub="handleToggleSub"
                @toggle-challenge="handleToggleChallenge"
                @open-login="handleOpenWebLogin"
              />

              <template v-for="section in guideSections" :key="section.key">
                <ChallengeBoardGroup
                  v-if="section.kind === 'board_group'"
                  :group="section.group"
                  :busy-action="busyWaveId === section.group.id ? busyWaveAction : ''"
                  @load-board="handleLoadBoardGroup"
                  @open-overlay="handleOpenBoardOverlay"
                  @copy-url="handleCopyBoardUrl"
                  @open-login="handleOpenWebLogin"
                />
                <ChallengeWaveCard
                  v-else
                  :wave="section.wave"
                  :busy-action="busyWaveId === section.wave.id ? busyWaveAction : ''"
                  @load-atlas="handleLoadAtlas"
                  @open-overlay="handleOpenOverlay"
                  @copy-url="handleCopyUrl"
                  @open-login="handleOpenWebLogin"
                />
              </template>
            </div>
          </template>

          <div v-else class="challenges-done-state">
            <el-empty
              :image-size="64"
              :description="isEn ? '40 / 40 Challenges Complete!' : '恭喜！本赛季 40 / 40 项挑战已全部完成'"
            />
          </div>
        </section>
      </div>
    </div>
  </PrimaryPageShell>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import { useChallengesStore } from '@/stores/challenges.js'
import { usePoeAccountStore } from '@/stores/poeAccount.js'
import { reportRuntimeError } from '@/utils/runtimeErrorReporter.js'
import ChallengeAtlasProgressPanel from './components/ChallengeAtlasProgressPanel.vue'
import ChallengePreferencePopover from './components/ChallengePreferencePopover.vue'
import ChallengeProgressList from './components/ChallengeProgressList.vue'
import ChallengeQuickStepList from './components/ChallengeQuickStepList.vue'
import ChallengeBoardGroup from './components/ChallengeBoardGroup.vue'
import ChallengeWaveCard from './components/ChallengeWaveCard.vue'

const router = useRouter()
const store = useChallengesStore()
const accountStore = usePoeAccountStore()

const isEn = computed(() => store.lang === 'en')
const busyWaveId = ref('')
const busyWaveAction = ref('')
const ch33 = computed(() => store.challenges.find((c) => c.index === 33) || null)
const showAtlasSummaryBar = computed(() => Boolean(ch33.value && !ch33.value.completed))

const seasonTitle = computed(() => {
  const patch = store.catalog?.patch || '3.30'
  if (isEn.value) {
    return `${patch} ${store.catalog?.seasonEn || 'Covens'}`
  }
  return `${patch} 暗影女巫会`
})

const completionPercent = computed(() => {
  const total = store.summary.totalChallenges || 40
  return Math.min(100, Math.round((store.summary.completedChallenges / total) * 100))
})

const stageCount = computed(() => (
  (store.quickSteps.length > 0 ? 1 : 0) + store.boardGroups.length + store.targetedWaves.length
))

const guideSections = computed(() => {
  const sections = []
  const groups = store.boardGroups || []
  // 严格按 boardGroups 顺序（1, 2, 3...）渲染，绝不二次倒置方案组；
  // earlyTargeted 仅插入在头部连续前期方案组之后
  let leadingEarlyGroups = 0
  while (
    leadingEarlyGroups < groups.length &&
    (groups[leadingEarlyGroups].waves || []).length > 0 &&
    (groups[leadingEarlyGroups].waves || []).every((w) => (w.difficulty || 3) <= 2)
  ) {
    leadingEarlyGroups += 1
  }
  const earlyTargeted = store.targetedWaves.filter((w) => (w.difficulty || 3) <= 2)
  const endgameTargeted = store.targetedWaves.filter((w) => (w.difficulty || 3) >= 3)

  for (const g of groups.slice(0, leadingEarlyGroups)) {
    sections.push({ kind: 'board_group', key: g.id, group: g })
  }
  for (const w of earlyTargeted) {
    sections.push({ kind: 'targeted_wave', key: w.id, wave: w })
  }
  for (const g of groups.slice(leadingEarlyGroups)) {
    sections.push({ kind: 'board_group', key: g.id, group: g })
  }
  for (const w of endgameTargeted) {
    sections.push({ kind: 'targeted_wave', key: w.id, wave: w })
  }
  return sections
})

const syncedTimeLabel = computed(() => {
  if (!store.syncedAt) return ''
  const d = new Date(store.syncedAt)
  if (Number.isNaN(d.getTime())) return ''
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
})

const syncButtonText = computed(() => {
  if (store.syncing) return store.syncStatusText || (isEn.value ? 'Syncing...' : '同步中...')
  return isEn.value ? 'Sync Progress' : '同步进度'
})

const budgetTooltip = computed(() => {
  if (store.hasPendingBudgetChange) {
    return isEn.value
      ? 'Atlas point budget changed; click Re-order and confirm to apply (locked boards unchanged)'
      : '异界点数已调整，重排顺序后生效（当前已锁定天赋盘不变）'
  }
  if (store.summary.budgetSource === 'atlas_passives_log') {
    return isEn.value
      ? 'Auto-filled from /atlaspassives log (editable; click Re-order to re-solve)'
      : '已自动读取游戏日志 /atlaspassives 异界点数（修改后点重排顺序生效）'
  }
  if (store.summary.budgetSource === 'synced_challenge_33') {
    return isEn.value
      ? 'Auto-filled from #33 synced Atlas points (editable; click Re-order to re-solve)'
      : '已自动读取 #33 异界圆满同步点数（修改后点重排顺序生效）'
  }
  if (store.summary.budgetSource === 'user') {
    return isEn.value
      ? 'Custom Atlas point budget applied to current locked boards'
      : '已按自定义异界点数规划当前方案（修改后点重排顺序生效）'
  }
  return isEn.value ? 'Default 150 Atlas points (editable; click Re-order to re-solve)' : '默认按 150 满点规划（修改后点重排顺序生效）'
})

function handleBudgetChange(val) {
  if (val == null) return
  store.setAtlasBudget(val)
}

function handleToggleSub(challengeIndex, subId, completed) {
  store.toggleSubItem(challengeIndex, subId, completed)
}

function handleToggleChallenge(challengeIndex, completed) {
  store.toggleChallenge(challengeIndex, completed)
}

async function handleReplanOrder() {
  const res = await store.requestReplanOrder({
    confirmImpl: async () => {
      try {
        await ElMessageBox.confirm(
          isEn.value
            ? 'This will recalculate wave order, wave contents, and all Atlas passive boards from your current remaining challenges, preferences, and Atlas points, replacing the currently locked guide plan (your challenge completion progress will not be affected).'
            : '确认后将按当前剩余未完成挑战、玩法偏好与异界点数，重新计算波次顺序、波次内容和对应异界天赋盘，并覆盖当前已锁定的跟跑方案（不影响挑战完成进度）。',
          isEn.value ? 'Confirm Re-order & Replan' : '确认重排顺序',
          {
            type: 'warning',
            confirmButtonText: isEn.value ? 'Confirm' : '确认',
            cancelButtonText: isEn.value ? 'Cancel' : '取消'
          }
        )
        return true
      } catch {
        return false
      }
    }
  })
  if (res?.cancelled || !res?.ok) return
  ElMessage.success(
    isEn.value
      ? 'Recalculated and locked new wave order & Atlas boards'
      : '已按当前进度重新计算并锁定新的波次顺序与异界天赋盘'
  )
}

async function handleSync() {
  try {
    const res = await store.syncFromOfficial({ interactive: true })
    if (res?.ok) {
      ElMessage.success(
        isEn.value
          ? `Synced ${res.completedCount}/${res.totalCount} challenges`
          : `同步完成：已完成 ${res.completedCount} / ${res.totalCount} 项`
      )
    } else if (res?.code === 'CANCELLED') {
      ElMessage.info(isEn.value ? 'Sync cancelled' : '已取消同步')
    } else if (res && res.code && !['UNAUTHENTICATED', 'NEED_LOGIN', 'LOGIN_REQUIRED', 'RATE_LIMITED'].includes(res.code)) {
      reportRuntimeError({ moduleKey: 'challenges', errorCode: res.code, message: res.error || res.message || '挑战同步失败', stage: 'sync' })
    }
  } catch (err) {
    reportRuntimeError({ moduleKey: 'challenges', error: err, stage: 'sync' })
    ElMessage.error(err?.message || '同步挑战进度失败')
  }
}

async function handleOpenWebLogin() {
  try {
    await accountStore.openWebLogin()
    ElMessage.info(isEn.value ? 'Complete login in the window, then click Sync.' : '请在弹出窗口完成官网登录，完成后再次点击「同步进度」')
  } catch (err) {
    // poe-account-open-web IPC 已由主进程 installIpcErrorDiagnostics 统一采集失败，避免双端重复上报。
    ElMessage.error(err?.message || '无法打开官网登录窗口')
  }
}

async function handleLoadBoardGroup(group) {
  busyWaveId.value = group.id
  busyWaveAction.value = 'board'
  try {
    const res = await store.loadBoardGroupIntoAtlasTree(group)
    if (!res?.ok) {
      ElMessage.warning(res?.error || '无法载入该方案天赋盘')
      return
    }
    await router.push({ path: '/map', query: { tab: 'atlas-tree' } })
    ElMessage.success(isEn.value ? 'Loaded Atlas board into Atlas Tree' : '已将该方案异界天赋盘载入异界天赋大盘')
  } catch (err) {
    reportRuntimeError({ moduleKey: 'challenges', error: err, stage: 'load_atlas' })
    ElMessage.error(err?.message || '载入方案天赋盘失败')
  } finally {
    busyWaveId.value = ''
    busyWaveAction.value = ''
  }
}

async function handleOpenBoardOverlay(group) {
  busyWaveId.value = group.id
  busyWaveAction.value = 'overlay'
  try {
    const res = await store.openBoardGroupInAtlasOverlay(group)
    if (!res?.ok) {
      ElMessage.warning(res?.error || '无法打开游戏内天赋参考窗')
      return
    }
    ElMessage.success(isEn.value ? 'Opened In-Game Atlas Reference Overlay' : '已推送方案天赋盘并打开游戏内悬浮参考窗')
  } catch (err) {
    reportRuntimeError({ moduleKey: 'challenges', error: err, stage: 'open_overlay' })
    ElMessage.error(err?.message || '打开悬浮参考窗失败')
  } finally {
    busyWaveId.value = ''
    busyWaveAction.value = ''
  }
}

async function handleCopyBoardUrl(group) {
  const ok = await store.copyBoardGroupOfficialUrl(group)
  if (ok) {
    ElMessage.success(isEn.value ? 'Copied official Atlas v6 URL' : '已复制官方 v6 异界天赋链接')
  } else {
    ElMessage.warning(isEn.value ? 'Failed to copy URL' : '复制链接失败')
  }
}

async function handleLoadAtlas(wave) {
  busyWaveId.value = wave.id
  busyWaveAction.value = 'board'
  try {
    const res = await store.loadWaveIntoAtlasTree(wave)
    if (!res?.ok) {
      ElMessage.warning(res?.error || '无法载入该波次天赋盘')
      return
    }
    await router.push({ path: '/map', query: { tab: 'atlas-tree' } })
    ElMessage.success(isEn.value ? 'Loaded wave board into Atlas Tree' : '已将波次联合天赋盘载入异界天赋大盘')
  } catch (err) {
    reportRuntimeError({ moduleKey: 'challenges', error: err, stage: 'load_atlas' })
    ElMessage.error(err?.message || '载入波次天赋盘失败')
  } finally {
    busyWaveId.value = ''
    busyWaveAction.value = ''
  }
}

async function handleOpenOverlay(wave) {
  busyWaveId.value = wave.id
  busyWaveAction.value = 'overlay'
  try {
    const res = await store.openWaveInAtlasOverlay(wave)
    if (!res?.ok) {
      ElMessage.warning(res?.error || '无法打开游戏内天赋参考窗')
      return
    }
    ElMessage.success(isEn.value ? 'Opened In-Game Atlas Reference Overlay' : '已推送波次天赋盘并打开游戏内悬浮参考窗')
  } catch (err) {
    reportRuntimeError({ moduleKey: 'challenges', error: err, stage: 'open_overlay' })
    ElMessage.error(err?.message || '打开悬浮参考窗失败')
  } finally {
    busyWaveId.value = ''
    busyWaveAction.value = ''
  }
}

async function handleCopyUrl(wave) {
  const ok = await store.copyWaveOfficialUrl(wave)
  if (ok) {
    ElMessage.success(isEn.value ? 'Copied official Atlas v6 URL' : '已复制官方 v6 异界天赋链接')
  } else {
    ElMessage.warning(isEn.value ? 'Failed to copy URL' : '复制链接失败')
  }
}

onMounted(() => {
  store.initMarketProgressListener({
    onAtlasPassivesApplied: (data) => {
      const maven = data?.categories?.mavenInvitations
      ElMessage.success(
        isEn.value
          ? `Auto-synced /atlaspassives: ${data.totalPoints}/${data.maxTotalPoints || 150} pts (Maven ${maven?.current ?? 0}/${maven?.max ?? 17})`
          : `已从游戏日志自动同步异界点数：${data.totalPoints}/${data.maxTotalPoints || 150}（贤主之邀 ${maven?.current ?? 0}/${maven?.max ?? 17}）`
      )
    }
  })
  void store.ensureLoaded()
})

onUnmounted(() => {
  store.disposeMarketListeners()
})
</script>

<style scoped lang="less">
.challenges-page {
  :deep(.primary-page__toolbar-bar) {
    padding: 10px 18px;
    border-bottom: 1px solid var(--border-base);
    background: var(--surface-1, var(--bg-primary));
  }

  :deep(.primary-page__body) {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    padding: 14px 18px 16px;
  }
}

.challenges-toolbar {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.challenges-toolbar__left {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  min-width: 0;
}

.season-tag {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.progress-ratio {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 13px;
  color: var(--text-secondary);

  strong {
    font-size: 16px;
    color: var(--brand-color);
  }
}

.progress-bar {
  width: 112px;
}

.sync-time {
  font-size: 12px;
  color: var(--text-secondary);
}

.challenges-toolbar__right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.budget-control {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.budget-control__label {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.budget-control__input {
  width: 88px;
}

.sync-btn {
  min-width: 88px;
}

.challenges-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow: hidden;
}

.challenges-alert {
  flex: 0 0 auto;
}

.login-prompt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.challenges-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 40px 16px;
}

.challenges-split {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(320px, 40fr) minmax(0, 60fr);
  gap: 16px;
  overflow: hidden;
}

.challenges-split__left {
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}

.challenges-split__right {
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow-y: auto;
  padding-right: 4px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.guide-summary {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
  padding: 2px 2px 0;
}

.guide-summary__saved {
  color: var(--success-color);
  font-weight: 500;
}

.guide-summary__respec {
  color: var(--brand-color);
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-weight: 500;
  cursor: default;
}

.guide-cards {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-bottom: 56px; // 避开右下角悬浮帮助按钮
}

.challenges-done-state {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);
  border-radius: var(--border-radius-md);
  padding: 40px 20px;
}

@media (max-width: 1024px) {
  .challenges-page {
    :deep(.primary-page__body) {
      overflow-y: auto;
    }
  }

  .challenges-body {
    overflow: visible;
    flex: 0 0 auto;
  }

  .challenges-split {
    display: flex;
    flex-direction: column;
    overflow: visible;
    height: auto;
  }

  .challenges-split__left,
  .challenges-split__right {
    height: auto;
    overflow: visible;
    padding-right: 0;
  }
}
</style>
