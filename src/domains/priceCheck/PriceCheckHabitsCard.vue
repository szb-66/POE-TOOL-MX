<template>
  <el-card class="habits-card">
    <template #header>
      <div class="habits-header">
        <div class="habits-header__title">
          <strong>预选习惯与固定管理</strong>
          <el-tag size="small" effect="plain" type="info">跨服共享</el-tag>
          <span class="habits-summary">
            {{ store.habits.totalPins }} 项固定 · {{ store.habits.totalActiveLearned }} 项生效习惯
          </span>
        </div>
        <div class="habits-header__actions">
          <el-switch
            :model-value="store.habits.learningEnabled"
            active-text="自动学习"
            inactive-text="仅用手动固定"
            @change="handleToggleLearning"
          />
          <el-button
            size="small"
            plain
            :disabled="store.habits.scopes.length === 0"
            @click="handleResetAll(false)"
          >清空自动学习</el-button>
          <el-button
            size="small"
            type="danger"
            plain
            :disabled="store.habits.scopes.length === 0"
            @click="handleResetAll(true)"
          >重置全部</el-button>
        </div>
      </div>
    </template>

    <div v-if="store.settings.initialSelection !== 'auto'" class="habits-mode-notice">
      <el-alert
        title="当前“词缀初始勾选”不是“自动”，习惯学习与手动固定仅在“自动”模式下生效。"
        type="warning"
        :closable="false"
        show-icon
      />
    </div>

    <div v-if="!store.habits.scopes.length" class="habits-empty">
      <p class="habits-empty__title">还没有记录到查价预选习惯</p>
      <p class="habits-empty__desc">
        在查价浮窗中调整勾选并点击“搜索”时，系统会按物品大类（区分普通/稀有与传奇）自动学习你的习惯，连续 2 次同向确认后下次自动生效；你也可以在浮窗中悬停点击小图钉或右键菜单直接手动固定某条词缀、属性或整类来源（如地图下所有基底/附魔）。
      </p>
    </div>

    <div v-else class="habits-body">
      <div class="scope-bar">
        <div class="scope-tabs" role="tablist" aria-label="物品品类分组">
          <button
            v-for="scope in store.habits.scopes"
            :key="scope.scopeKey"
            type="button"
            class="scope-tab"
            :class="{ active: selectedScopeKey === scope.scopeKey }"
            role="tab"
            :aria-selected="selectedScopeKey === scope.scopeKey"
            @click="selectedScopeKey = scope.scopeKey"
          >
            <span>{{ scope.label }}</span>
            <small>{{ scope.pinCount + scope.activeLearnedCount }}</small>
          </button>
        </div>
        <el-button
          v-if="activeScope"
          size="small"
          text
          type="danger"
          @click="handleResetScope(activeScope)"
        >清空此品类</el-button>
      </div>

      <div v-if="activeScope" class="scope-detail">
        <section class="habit-section">
          <div class="habit-section__head">
            <h4>手动固定（{{ activeScope.pins.length }}）</h4>
            <span class="habit-section__hint">优先级最高：单条固定 &gt; 词缀类型固定 &gt; 自动学习 &gt; 系统默认</span>
          </div>
          <div v-if="!activeScope.pins.length" class="section-empty">
            该品类暂无手动固定规则。在查价浮窗中悬停词缀/属性点击图钉，或右键即可快速添加。
          </div>
          <div v-else class="habit-list">
            <div v-for="item in activeScope.pins" :key="`pin:${item.kind}:${item.key}`" class="habit-item">
              <el-tag size="small" :type="kindTagType(item.kind)" effect="plain">{{ kindLabel(item.kind) }}</el-tag>
              <span class="habit-item__label" :title="item.label">{{ item.label }}</span>
              <div class="habit-item__controls">
                <template v-if="item.kind === 'state'">
                  <el-select
                    :model-value="item.value"
                    size="small"
                    class="state-pin-select"
                    @change="(val) => handleChangeStatePin(item, val)"
                  >
                    <el-option label="固定：任意" value="any" />
                    <el-option label="固定：是" value="true" />
                    <el-option label="固定：否" value="false" />
                  </el-select>
                </template>
                <template v-else-if="item.kind === 'rarity'">
                  <el-select
                    :model-value="item.value"
                    size="small"
                    class="state-pin-select"
                    @change="(val) => handleChangeRarityPin(item, val)"
                  >
                    <el-option
                      v-for="option in rarityOptions"
                      :key="option.value"
                      :label="`固定：${option.label}`"
                      :value="option.value"
                    />
                  </el-select>
                </template>
                <template v-else>
                  <el-button
                    size="small"
                    :type="item.mode === 'always' ? 'primary' : 'warning'"
                    plain
                    @click="handleToggleBoolPin(item)"
                  >{{ item.mode === 'always' ? '总是勾选' : '总是不选' }}</el-button>
                </template>
                <el-button size="small" text type="danger" @click="handleRemoveEntry(item, 'pins')">删除</el-button>
              </div>
            </div>
          </div>
        </section>

        <section class="habit-section">
          <div class="habit-section__head">
            <h4>自动学习记录（{{ activeScope.learned.length }}）</h4>
            <span class="habit-section__hint">连续 2 次同向搜索后自动生效，支持一键转为永久固定或遗忘</span>
          </div>
          <div v-if="!activeScope.learned.length" class="section-empty">
            该品类暂无自动学习记录。
          </div>
          <div v-else class="habit-list">
            <div v-for="item in activeScope.learned" :key="`learned:${item.kind}:${item.key}`" class="habit-item">
              <el-tag size="small" :type="kindTagType(item.kind)" effect="plain">{{ kindLabel(item.kind) }}</el-tag>
              <span class="habit-item__label" :title="item.label">{{ item.label }}</span>
              <el-tag size="small" :type="learnedStatusType(item)" effect="light">
                {{ learnedStatusText(item) }}
              </el-tag>
              <span class="habit-item__samples">{{ item.samples }} 次样本</span>
              <div class="habit-item__controls">
                <el-button size="small" plain @click="handlePromoteLearnedToPin(item)">转为固定</el-button>
                <el-button size="small" text type="danger" @click="handleRemoveEntry(item, 'learned')">遗忘</el-button>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  </el-card>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { usePriceCheckStore } from '@/stores/priceCheck'
import { PRICE_CHECK_RARITY_OPTIONS } from '../../../shared/priceCheckMetadata.js'
import { HABIT_PIN_MODES, formatRarityValueLabel, formatStateValueLabel } from '../../../shared/priceCheckSelectionHabits.js'

const rarityOptions = PRICE_CHECK_RARITY_OPTIONS

const store = usePriceCheckStore()
const selectedScopeKey = ref('')

watch(
  () => store.habits.scopes,
  (scopes) => {
    if (!scopes.length) {
      selectedScopeKey.value = ''
      return
    }
    if (!scopes.some((scope) => scope.scopeKey === selectedScopeKey.value)) {
      selectedScopeKey.value = scopes[0].scopeKey
    }
  },
  { immediate: true }
)

const activeScope = computed(() => (
  store.habits.scopes.find((scope) => scope.scopeKey === selectedScopeKey.value) || null
))

function kindLabel(kind) {
  return ({
    stat: '具体词缀',
    statType: '词缀类型',
    property: '物品属性',
    identity: '底材名称',
    state: '状态过滤',
    rarity: '稀有度'
  })[kind] || kind
}

function kindTagType(kind) {
  return ({
    stat: 'primary',
    statType: 'success',
    property: 'warning',
    identity: 'info',
    state: 'info',
    rarity: 'warning'
  })[kind] || 'info'
}

function learnedStatusType(item) {
  if (!item.active) return 'info'
  if (item.kind === 'state' || item.kind === 'rarity') return 'success'
  return item.decision ? 'success' : 'warning'
}

function learnedStatusText(item) {
  if (item.kind === 'state') {
    const valText = formatStateValueLabel(item.active ? item.decision : item.streakValue)
    return item.active ? `已生效：${valText}` : `学习中（${valText} · ${item.streakCount}/2）`
  }
  if (item.kind === 'rarity') {
    const valText = formatRarityValueLabel(item.active ? item.decision : item.streakValue)
    return item.active ? `已生效：${valText}` : `学习中（${valText} · ${item.streakCount}/2）`
  }
  if (item.active) {
    return item.decision ? '已生效：自动勾选' : '已生效：自动不选'
  }
  const leanText = item.streakValue ? '倾向勾选' : '倾向不选'
  return `学习中（${leanText} · ${item.streakCount}/2）`
}

async function handleToggleLearning(enabled) {
  try {
    await store.setHabitLearningEnabled(enabled)
    ElMessage.success(enabled ? '已开启查价习惯自动学习' : '已暂停自动学习（手动固定继续生效）')
  } catch (error) {
    ElMessage.error(error?.message || '更新学习开关失败')
  }
}

async function handleToggleBoolPin(item) {
  const nextMode = item.mode === HABIT_PIN_MODES.ALWAYS ? HABIT_PIN_MODES.NEVER : HABIT_PIN_MODES.ALWAYS
  try {
    await store.setHabitPin({
      scopeKey: item.scopeKey,
      kind: item.kind,
      key: item.key,
      mode: nextMode,
      label: item.label
    })
  } catch (error) {
    ElMessage.error(error?.message || '切换固定模式失败')
  }
}

async function handleChangeStatePin(item, value) {
  try {
    await store.setHabitPin({
      scopeKey: item.scopeKey,
      kind: 'state',
      key: item.key,
      mode: HABIT_PIN_MODES.VALUE,
      value,
      label: item.label
    })
  } catch (error) {
    ElMessage.error(error?.message || '更新状态固定值失败')
  }
}

async function handleChangeRarityPin(item, value) {
  try {
    await store.setHabitPin({
      scopeKey: item.scopeKey,
      kind: 'rarity',
      key: item.key,
      mode: HABIT_PIN_MODES.VALUE,
      value,
      label: item.label
    })
  } catch (error) {
    ElMessage.error(error?.message || '更新稀有度固定值失败')
  }
}

async function handlePromoteLearnedToPin(item) {
  try {
    if (item.kind === 'state' || item.kind === 'rarity') {
      const value = item.active ? item.decision : item.streakValue
      await store.setHabitPin({
        scopeKey: item.scopeKey,
        kind: item.kind,
        key: item.key,
        mode: HABIT_PIN_MODES.VALUE,
        value: value || 'any',
        label: item.label
      })
    } else {
      const targetEnabled = item.active ? item.decision : item.streakValue
      await store.setHabitPin({
        scopeKey: item.scopeKey,
        kind: item.kind,
        key: item.key,
        mode: targetEnabled ? HABIT_PIN_MODES.ALWAYS : HABIT_PIN_MODES.NEVER,
        label: item.label
      })
    }
    ElMessage.success('已转为手动固定')
  } catch (error) {
    ElMessage.error(error?.message || '转为固定失败')
  }
}

async function handleRemoveEntry(item, bucket) {
  try {
    await store.removeHabitEntry({
      scopeKey: item.scopeKey,
      bucket,
      kind: item.kind,
      key: item.key
    })
  } catch (error) {
    ElMessage.error(error?.message || '删除记录失败')
  }
}

async function handleResetScope(scope) {
  try {
    await ElMessageBox.confirm(
      `确定要清空“${scope.label}”下的所有手动固定和自动学习习惯吗？`,
      '清空品类习惯',
      { type: 'warning', confirmButtonText: '确定清空', cancelButtonText: '取消' }
    )
    await store.resetHabits({ scopeKey: scope.scopeKey, includePins: true })
    ElMessage.success(`已清空“${scope.label}”的预选习惯`)
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(error?.message || '清空失败')
    }
  }
}

async function handleResetAll(includePins) {
  const message = includePins
    ? '确定要重置所有品类的查价习惯（包含所有手动固定与自动学习记录）吗？'
    : '确定要清空所有品类的自动学习记录吗？你的手动固定规则将被保留。'
  try {
    await ElMessageBox.confirm(message, includePins ? '重置全部习惯' : '清空自动学习', {
      type: 'warning',
      confirmButtonText: '确定',
      cancelButtonText: '取消'
    })
    await store.resetHabits({ scopeKey: null, includePins })
    ElMessage.success(includePins ? '已重置全部查价习惯' : '已清空自动学习记录')
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(error?.message || '重置失败')
    }
  }
}
</script>

<style scoped lang="less">
.habits-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.habits-header__title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.habits-summary {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.habits-header__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.habits-mode-notice {
  margin-bottom: 14px;
}
.habits-empty {
  padding: 12px 4px;
}
.habits-empty__title {
  margin: 0 0 6px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}
.habits-empty__desc {
  margin: 0;
  color: var(--el-text-color-secondary);
  font-size: 13px;
  line-height: 1.65;
}
.scope-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.scope-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.scope-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  font-size: 12px;
  color: var(--el-text-color-regular);
  background: var(--el-fill-color-light);
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.scope-tab:hover {
  border-color: var(--el-color-primary-light-5);
  color: var(--el-text-color-primary);
}
.scope-tab.active {
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary);
  font-weight: 600;
}
.scope-tab small {
  padding: 0 5px;
  border-radius: 999px;
  background: var(--el-fill-color-darker);
  color: var(--el-text-color-secondary);
  font-size: 11px;
}
.scope-tab.active small {
  background: var(--el-color-primary);
  color: #fff;
}
.scope-detail {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.habit-section__head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.habit-section__head h4 {
  margin: 0;
  font-size: 14px;
  color: var(--el-text-color-primary);
}
.habit-section__hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.section-empty {
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--el-fill-color-lighter);
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.habit-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.habit-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-fill-color-blank);
}
.habit-item__label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--el-text-color-primary);
}
.habit-item__samples {
  flex: 0 0 auto;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.habit-item__controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}
.state-pin-select {
  width: 118px;
}
</style>
