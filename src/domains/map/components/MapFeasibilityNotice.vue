<template>
  <div v-if="warning" class="feasibility-notice" aria-live="polite" aria-atomic="true">
    <el-alert type="error" :closable="false" show-icon :title="title">
      <p class="scope">按当前类别所有底子的理论上限检查，不含品质加成，仅提示，不影响洗图。</p>
      <p v-for="reason in activeResult?.reasons || []" :key="reason">{{ reason }}</p>
      <p v-if="conditionText">当前条件：{{ conditionText }}</p>
      <p v-if="requiredText">必出词缀：{{ requiredText }}</p>
      <p v-if="activeResult.status === 'blacklist-impossible' && activeResult.blacklist?.length">当前黑名单：{{ activeResult.blacklist.join('、') }}</p>
      <p v-for="item in exceededBounds" :key="item.key">{{ STAT_LABELS[item.key] }}理论上界不超过 {{ item.upper }}%，要求至少 {{ item.value }}%。</p>
      <p v-if="targetKind !== 'heist'" class="scope">检查针对瓦尔前的洗练条件；白名单作为直接放行通道，不屏蔽常规条件冲突提醒。</p>
      <p v-if="activeResult?.snapshotDate" class="scope">词缀快照：{{ activeResult.snapshotDate }} · POE {{ activeResult.gameVersion }}</p>
    </el-alert>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { STAT_LABELS } from '../mapFeasibility.js'
import { createFeasibilityRunner } from '../mapFeasibilityRunner.js'
import { currentServer } from '@/utils/serverContext.js'

const props = defineProps({
  profile: { type: Object, required: true },
  targetKind: { type: String, required: true },
  // 当父组件已经托管 Worker 计算时直接透传结果，避免重复启动 Worker。
  externalResult: { type: Object, default: undefined }
})

const internalResult = ref(null)
const usesExternal = computed(() => props.externalResult !== undefined)
const activeResult = computed(() => usesExternal.value ? props.externalResult : internalResult.value)
const warning = computed(() => ['blacklist-impossible', 'conditions-impossible'].includes(activeResult.value?.status))
const title = computed(() => activeResult.value?.status === 'blacklist-impossible' ? '黑名单导致当前条件无法洗出' : '当前条件超出理论可达范围')
const conditionText = computed(() => (activeResult.value?.conditions || []).map(c => `${c.mode === 'optional' ? '挑选' : '必选'}${STAT_LABELS[c.key]} ≥ ${c.value}%`).join('；') + ((activeResult.value?.conditions || []).some(c => c.mode === 'optional') ? `（挑选需满足 ${activeResult.value.selectedCount} 项）` : ''))
const requiredText = computed(() => {
  const mods = activeResult.value?.requiredMods || []
  if (!mods.length) return ''
  const modeText = activeResult.value?.requiredMode === 'atLeast'
    ? `至少命中 ${activeResult.value.requiredCount} 条`
    : '全部命中'
  return `${mods.join('、')}（${modeText}）`
})
const exceededBounds = computed(() => (activeResult.value?.conditions || []).filter(c => Number.isFinite(activeResult.value?.upperBounds?.[c.key]) && activeResult.value.upperBounds[c.key] < c.value).map(c => ({ ...c, upper: activeResult.value.upperBounds[c.key] })))

let runner = null
if (!usesExternal.value) {
  runner = createFeasibilityRunner({
    createWorker: () => new Worker(new URL('../mapFeasibilityWorker.js', import.meta.url), { type: 'module' }),
    onPending: () => { internalResult.value = null },
    onResult: value => { internalResult.value = value }
  })
  watch(
    () => ({ kind: props.targetKind, serverId: currentServer.id, profile: { match: props.profile.match, exalted: props.profile.exalted } }),
    input => runner?.update(input),
    { deep: true, immediate: true }
  )
}
onBeforeUnmount(() => runner?.dispose())
</script>

<style scoped lang="less">
.feasibility-notice { margin-bottom: 16px; }
p { margin: 4px 0; overflow-wrap: anywhere; }
.scope { color: var(--text-secondary); font-size: 12px; }
</style>
