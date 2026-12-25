<template>
  <div v-if="store.selectedItems.length || store.bundleResult || store.bundleLoading || store.bundleError" class="bundle-bar">
    <div class="bundle-left">
      <div class="bundle-title">
        <strong v-if="store.selectedItems.length">组合试算清单（已勾选 {{ store.selectedItems.length }} 项）</strong>
        <strong v-else-if="store.bundleResult?.recovered">
          已恢复的在线组合试算结果{{ recoveredItemCount ? `（${recoveredItemCount} 项）` : '' }}
        </strong>
        <strong v-else>组合试算结果</strong>
        <el-button link size="small" @click="store.clearSelection()">
          {{ store.selectedItems.length ? '清空' : '关闭结果' }}
        </el-button>
      </div>
      <div v-if="store.selectedItems.length" class="bundle-tags">
        <el-tag
          v-for="item in store.selectedItems"
          :key="item.id"
          size="small"
          closable
          disable-transitions
          @close="store.toggleSelectCard(item)"
        >
          {{ item.title }}
        </el-tag>
      </div>
      <div v-else-if="recoveredItemTitles.length" class="bundle-tags">
        <el-tag
          v-for="(title, idx) in recoveredItemTitles"
          :key="`${idx}:${title}`"
          size="small"
          type="info"
          disable-transitions
        >
          {{ title }}
        </el-tag>
      </div>
      <div v-if="store.bundleError" class="bundle-error">{{ store.bundleError }}</div>
      <div v-if="store.bundleResult" class="bundle-result-row">
        <el-tag :type="store.bundleResult.constraints.passed ? 'success' : 'danger'" size="small">
          {{ store.bundleResult.constraints.passed ? '组合校验通过' : '组合存在约束缺口' }}
        </el-tag>
        <span>
          联合总 DPS：<strong>{{ fmtPct(store.bundleResult.delta.dpsPct) }}</strong>
          （{{ fmtNum(store.bundleResult.before.primaryDps) }} → {{ fmtNum(store.bundleResult.after.primaryDps) }}）
        </span>
        <template v-if="store.bundleResult.delta?.ehpAsymptotic">
          <span>
            物理一击：<strong>{{ fmtPct(store.bundleResult.delta.physMaxHitPct) }}</strong>
          </span>
          <span>
            元素一击：<strong>{{ fmtPct(store.bundleResult.delta.eleMaxHitPct) }}</strong>
          </span>
          <el-tooltip
            :content="`高格挡/受击回复构筑的 PoB 原始 EHP（${fmtPct(store.bundleResult.delta.ehpPct)}）处于近无穷奇点区间，已按一击线锚定评估`"
            placement="top"
            :show-after="160"
          >
            <span class="cursor-help">
              联合总 EHP：<strong>{{ fmtPct(resolveBundleEhpPct(store.bundleResult.delta)) }}</strong>
            </span>
          </el-tooltip>
        </template>
        <span v-else>
          联合总 EHP：<strong>{{ fmtPct(store.bundleResult.delta.ehpPct) }}</strong>
        </span>
        <el-tooltip
          v-if="bundleHealthDisplay"
          :content="bundleHealthDisplay.tooltip"
          placement="top"
          :show-after="160"
        >
          <span
            class="bundle-health-pill cursor-help"
            :class="`tone-${bundleHealthDisplay.badgeTone}`"
          >
            {{ bundleHealthDisplay.badgeText }}
          </span>
        </el-tooltip>
        <span v-if="!store.bundleResult.constraints.passed" class="bundle-error">
          {{ store.bundleResult.constraints.violations.map(v => v.message).join('；') }}
        </span>
      </div>
      <div v-if="bundleHealthDisplay?.riskLines?.length" class="bundle-health-risks">
        <span
          v-for="(line, rIdx) in bundleHealthDisplay.riskLines"
          :key="rIdx"
          class="bundle-risk-line"
          :class="`tone-${line.tone}`"
        >
          {{ line.text }}
        </span>
      </div>
    </div>

    <div class="bundle-actions">
      <el-button
        v-if="store.selectedItems.length"
        type="primary"
        :loading="store.bundleLoading"
        :disabled="store.hasActiveTask && !store.bundleLoading"
        @click="store.simulateBundle()"
      >
        {{ store.isOnlineMode ? '执行在线 PoB 组合试算' : '执行 PoB 组合试算' }}
      </el-button>
      <el-button v-if="store.bundleResult?.code" type="success" plain @click="copyBundleCode">
        复制试算后新 PoB 码
      </el-button>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { ElMessage } from 'element-plus'
import { electronApi } from '@/api/electron.js'
import { usePobAdvisorStore } from './advisorStore.js'
import { formatSwapHealthDisplay } from './swapHealthDisplay.js'

const store = usePobAdvisorStore()
const bundleHealthDisplay = computed(() => formatSwapHealthDisplay(store.bundleResult))

const recoveredItemTitles = computed(() =>
  Array.isArray(store.bundleResult?.itemTitles)
    ? store.bundleResult.itemTitles.map(t => String(t || '').trim()).filter(Boolean)
    : []
)
const recoveredItemCount = computed(() =>
  recoveredItemTitles.value.length || Number(store.bundleResult?.patchCount) || 0
)

function fmtPct(v) {
  const n = Number(v) || 0
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`
}

function resolveBundleEhpPct(delta) {
  if (!delta) return 0
  if (delta.ehpAsymptotic && Number.isFinite(Number(delta.effectiveEhpPct))) {
    return Number(delta.effectiveEhpPct)
  }
  return Number(delta.ehpPct) || 0
}

function fmtNum(v) {
  const n = Number(v) || 0
  if (n >= 1e8) return `${(n / 1e8).toFixed(2)}亿`
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万`
  return Math.round(n).toLocaleString()
}

async function copyBundleCode() {
  if (!store.bundleResult?.code) return
  const res = await electronApi.clipboard.writeText(store.bundleResult.code)
  if (res?.success === false) ElMessage.error('复制 PoB 导入码失败')
  else ElMessage.success('组合试算后的新 PoB 导入码已复制，可直接粘贴到 PoeCharm 核验')
}
</script>

<style scoped lang="less">
.bundle-bar {
  position: sticky;
  bottom: 0;
  z-index: 20;
  margin-top: 18px;
  padding: 14px 18px;
  border: 1px solid var(--el-color-primary);
  border-radius: 10px;
  background: var(--bg-primary);
  box-shadow: 0 -4px 18px rgba(0, 0, 0, 0.14);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}
.bundle-left { flex: 1; min-width: 260px; display: flex; flex-direction: column; gap: 6px; }
.bundle-title { display: flex; align-items: center; gap: 10px; font-size: 13.5px; }
.bundle-tags { display: flex; gap: 6px; flex-wrap: wrap; }
.bundle-result-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 12.5px;
  padding-top: 4px;
}
.bundle-error { color: var(--el-color-danger); font-size: 12px; }
.bundle-health-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 600;
  font-family: var(--font-numeric, monospace);
  border: 1px solid var(--border-base);
  &.tone-up {
    color: var(--success-color);
    border-color: color-mix(in srgb, var(--success-color) 36%, transparent);
    background: color-mix(in srgb, var(--success-color) 11%, transparent);
  }
  &.tone-down {
    color: var(--danger-color);
    border-color: color-mix(in srgb, var(--danger-color) 42%, transparent);
    background: color-mix(in srgb, var(--danger-color) 12%, transparent);
  }
  &.tone-warn {
    color: var(--warning-color);
    border-color: color-mix(in srgb, var(--warning-color) 40%, transparent);
    background: color-mix(in srgb, var(--warning-color) 12%, transparent);
  }
  &.tone-neu {
    color: var(--text-secondary);
    background: var(--surface-2, var(--bg-secondary));
  }
}
.bundle-health-risks {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 11.5px;
}
.bundle-risk-line {
  &.tone-danger { color: var(--danger-color); font-weight: 600; }
  &.tone-warn { color: var(--warning-color); }
  &.tone-ok { color: var(--success-color); }
}
.cursor-help { cursor: help; }
.bundle-actions { display: flex; gap: 8px; flex-wrap: wrap; flex-shrink: 0; }
</style>
