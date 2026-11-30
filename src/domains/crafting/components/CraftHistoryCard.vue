<template>
  <el-card class="history-card">
    <template #header>
      <div class="card-heading">
        <b>制作历史（{{ store.session.history.length }}）</b>
        <small v-if="totalSpent.length">累计消耗：{{ formatCosts(totalSpent) }}</small>
      </div>
    </template>

    <el-timeline v-if="store.session.history.length">
      <el-timeline-item
        v-for="(record, index) in reversedHistory"
        :key="store.session.history.length - index"
        :timestamp="`步骤 ${store.session.history.length - index}`"
      >
        <b>{{ record.event.actionName }}</b>
        <p>{{ record.event.summary }}</p>
        <small v-if="record.event.guaranteedModifier">保证词缀：{{ record.event.guaranteedModifier.text }}</small>
        <small v-if="record.event.guaranteedModifiers?.length">
          保证词缀：{{ record.event.guaranteedModifiers.map((entry) => `${entry.sourceItemName ? `${entry.sourceItemName} · ` : ''}${entry.text}`).join('；') }}
        </small>
        <small v-if="record.event.guaranteedTag">保证标签：{{ harvestTagLabel(record.event.guaranteedTag) }}</small>
        <small v-if="record.event.originalTags?.length">
          原词缀标签按 {{ record.event.weightMultiplier }} 倍权重参与重铸：{{ record.event.originalTags.map(harvestTagLabel).join(' / ') }}
        </small>
        <small v-if="record.event.convertedFrom">转换：{{ affixText(record.event.convertedFrom) }} → {{ affixText(record.event.convertedTo) }}</small>
        <small v-if="record.event.removedModifier">移除：{{ affixText(record.event.removedModifier) }}</small>
        <small v-if="record.event.addedModifier">添加：{{ affixText(record.event.addedModifier) }}</small>
        <small v-if="record.event.guaranteedInfluenceModifier">保证势力词缀：{{ record.event.guaranteedInfluenceModifier.text }}</small>
        <small v-if="record.event.influenceChange">
          势力：{{ formatInfluences(record.event.influenceChange.before) }} → {{ formatInfluences(record.event.influenceChange.after) }}
        </small>
        <small v-if="record.event.qualityEffect">品质效果：{{ record.event.qualityEffect }}</small>
        <small v-if="record.event.fossils?.length">化石：{{ record.event.fossils.map((entry) => entry.name).join(' + ') }}</small>
        <small v-if="record.event.tangled">纠缠揭示：更多{{ record.event.tangled.moreLabel }}，无{{ record.event.tangled.blockedLabel }}</small>
        <small v-if="record.event.createdItem">结果：原物品与一个副本均获得 Split</small>
        <small v-if="record.event.replacedCraft">替换：{{ record.event.replacedCraft.text || record.event.replacedCraft.name }}</small>
        <small v-if="record.event.eldritchBefore">
          古灵支配：{{ record.event.dominanceBefore.label }} → {{ record.event.dominanceAfter.label }}
        </small>
        <small v-if="record.event.conflict">
          冲突结果：{{ eldritchSourceLabel(record.event.conflict.upgradeSource) }}升级，{{ eldritchSourceLabel(record.event.conflict.downgradeSource) }}降级（操作前估计 {{ formatPercent(record.event.conflict[`${record.event.conflict.upgradeSource}UpgradeChance`]) }}）
        </small>
        <small v-if="record.event.addedInfluenceModifier">新增势力词缀：{{ affixText(record.event.addedInfluenceModifier) }}</small>
        <small v-if="record.event.upgradedFrom">
          统御升阶：{{ affixText(record.event.upgradedFrom) }} → {{ affixText(record.event.upgradedTo) }}{{ record.event.rerolledElevated ? '（尊崇 T1 重骰）' : '' }}
        </small>
        <small v-if="record.event.inheritedModifiers?.length">
          觉醒继承：{{ record.event.inheritedModifiers.map((entry) => `${influenceLabel(entry.influence)} · ${affixText(entry.modifier)}`).join('；') }}
        </small>
        <small v-if="record.event.discardedConflict">
          ModGroup 冲突丢弃：{{ influenceLabel(record.event.discardedConflict.influence) }} · {{ affixText(record.event.discardedConflict.modifier) }}
        </small>
        <small v-if="record.event.donorConsumed">供体已销毁</small>
        <small v-if="record.event.costs?.length">消耗：{{ formatCosts(record.event.costs) }}</small>
        <small v-if="record.event.pendingVeil">未揭露占位：{{ record.event.pendingVeil.affixType === 'prefix' ? '前缀' : '后缀' }}</small>
        <small v-if="record.event.unveilOptions?.length">揭露三选一：{{ record.event.unveilOptions.map((entry) => entry.text).join('；') }}</small>
        <small v-if="record.event.selectedModifier">揭露结果：{{ affixText(record.event.selectedModifier) }}</small>
        <small v-if="record.event.fracturedModifier">破裂锁定：{{ affixText(record.event.fracturedModifier) }}</small>
        <small v-if="record.event.corruptionOutcome">瓦尔结果：{{ record.event.corruptionOutcomeLabel }}</small>
        <small v-if="record.event.corruptedImplicit">腐化固定词缀：{{ record.event.corruptedImplicit.rolledText || record.event.corruptedImplicit.text }}</small>
        <small v-if="record.event.corruptionReplacedImplicit">替换隐式：{{ record.event.corruptionReplacedImplicit.text }}</small>
        <small v-if="record.event.qualityChange">品质：{{ record.event.qualityChange.before }}% → {{ record.event.qualityChange.after }}%</small>
        <small v-if="record.event.catalystQualityChange">
          催化剂品质：{{ record.event.catalystQualityChange.beforeLabel }} → {{ record.event.catalystQualityChange.afterLabel }}
        </small>
        <small v-if="record.event.socketChange">孔色：{{ record.event.socketChange.before }} → {{ record.event.socketChange.after }}</small>
        <small v-if="record.event.linkChange">连接：{{ record.event.linkChange.before }} → {{ record.event.linkChange.after }}</small>
        <small v-if="record.event.implicitChange">
          固有词缀：{{ record.event.implicitChange.before.filter(Boolean).join('；') }} → {{ record.event.implicitChange.after.filter(Boolean).join('；') }}
        </small>
        <small v-if="record.event.baseDefenceChange">
          基础防御：{{ record.event.baseDefenceChange.percentileBefore }}%（{{ formatBaseDefences(record.event.baseDefenceChange.before) }}）→ {{ record.event.baseDefenceChange.percentileAfter }}%（{{ formatBaseDefences(record.event.baseDefenceChange.after) }}）
        </small>
        <small v-if="record.event.createdItems?.length">分裂产生 {{ record.event.createdItems.length }} 件待选物品</small>
        <small v-if="record.event.selectedItemId">选择分裂产物：{{ record.event.selectedItemId }}</small>
        <small v-if="record.event.imprintCreated">已创建并绑定当前物品的拓印</small>
        <small v-if="record.event.imprintRestored">已恢复并消费拓印</small>
        <small v-if="record.event.foreseeingApplied">已应用希内科拉预见状态</small>
        <small v-if="record.event.foreseeingConsumed">本次修改已消费预见状态</small>
        <small v-if="record.event.createdMirrorItem">
          原件未改变；生成镜像副本并切换当前目标：{{ record.event.createdMirrorItem.itemId }}
        </small>
        <small v-if="record.event.removedEnchantment">移除附魔：{{ record.event.removedEnchantment }}</small>
      </el-timeline-item>
    </el-timeline>
    <el-empty v-else description="尚未进行制作" :image-size="48" />
  </el-card>
</template>

<script setup>
import { computed } from 'vue'
import { useCraftingStore } from '../craftingStore.js'
import {
  affixText,
  eldritchSourceLabel,
  formatBaseDefences,
  formatCosts,
  formatInfluences,
  formatPercent,
  harvestTagLabel,
  sourceLabel
} from './craftLabels.js'

const store = useCraftingStore()

const reversedHistory = computed(() => [...(store.session?.history ?? [])].reverse())

const totalSpent = computed(() => {
  const totals = new Map()
  for (const record of store.session?.history ?? []) {
    for (const cost of record.event?.costs ?? []) {
      const current = totals.get(cost.resourceId) ?? {
        resourceId: cost.resourceId,
        resourceName: cost.resourceName,
        amount: 0
      }
      current.amount += Number(cost.amount) || 0
      totals.set(cost.resourceId, current)
    }
  }
  return [...totals.values()]
})

function influenceLabel(influence) {
  return store.influence.influenceLabels?.[influence] || sourceLabel({ source: influence })
}
</script>

<style scoped lang="less">
.card-heading { display: flex; align-items: center; justify-content: space-between; gap: 14px; }
.history-card :deep(.el-timeline-item__content) {
  p { margin: 3px 0; color: var(--text-secondary); }
  small { display: block; margin-top: 2px; color: var(--text-secondary); }
}
</style>
