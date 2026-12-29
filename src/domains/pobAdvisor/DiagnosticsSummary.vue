<template>
  <section v-if="report" class="hero-card">
    <!-- 顶部身份、健康度与主操作 -->
    <div class="hero-top">
      <div class="hero-identity">
        <div class="score-ring" :class="healthTone" :aria-label="`构筑健康度 ${diagnostics.healthScore}`">
          <svg viewBox="0 0 60 60" aria-hidden="true">
            <circle class="ring-bg" cx="30" cy="30" r="24" />
            <circle
              class="ring-fg"
              cx="30"
              cy="30"
              r="24"
              :stroke-dasharray="ringCircumference"
              :stroke-dashoffset="ringOffset"
            />
          </svg>
          <div class="score-num">
            <strong>{{ diagnostics.healthScore }}</strong>
            <span>健康度</span>
          </div>
        </div>

        <div class="hero-title-wrap">
          <div class="hero-title-row">
            <h2 class="hero-title">
              Lv.{{ summary.level }} {{ summary.ascendClassNameZh || summary.classNameZh || summary.ascendClassName || summary.className }} · {{ heroMainSkillLabel }}
            </h2>
            <span class="verdict-pill" :class="healthTone">{{ verdictTag }}</span>
            <span v-if="healthSummary?.grade" class="meta-pill meta-pill--grade" :class="healthTone">
              {{ healthSummary.grade }} · {{ healthSummary.stageLabelZh }}
            </span>
            <span v-for="flag in (healthSummary?.conditionalLabels || [])" :key="flag" class="meta-pill meta-pill--cond">
              {{ flag }}
            </span>
            <span v-if="report.hasReferenceBuild" class="meta-pill">已载入参考 PoB</span>
          </div>
          <p class="hero-verdict-line">{{ verdictLine }}</p>
        </div>
      </div>

      <div class="hero-actions">
        <el-select
          :model-value="selectedMainSkillKey"
          size="small"
          class="skill-select"
          :class="{ 'skill-select--compact': mainSkillPartOptions.length > 1 }"
          :disabled="store.hasActiveTask"
          @change="onChangeMainSkill"
        >
          <el-option
            v-for="opt in mainSkillOptions"
            :key="opt.value"
            :label="opt.label"
            :value="opt.value"
          >
            <div class="skill-opt-row">
              <span class="skill-opt-name">{{ opt.shortLabel }}</span>
              <span v-if="opt.meta" class="skill-opt-meta">{{ opt.meta }}</span>
            </div>
          </el-option>
        </el-select>
        <el-select
          v-if="mainSkillPartOptions.length > 1"
          :model-value="selectedMainSkillPart"
          size="small"
          class="skill-part-select"
          :disabled="store.hasActiveTask"
          @change="onChangeMainSkillPart"
        >
          <el-option
            v-for="opt in mainSkillPartOptions"
            :key="opt.value"
            :label="opt.label"
            :value="opt.value"
          >
            <div class="skill-opt-row">
              <span class="skill-opt-name">{{ opt.shortLabel }}</span>
              <span v-if="opt.meta" class="skill-opt-meta">{{ opt.meta }}</span>
            </div>
          </el-option>
        </el-select>
        <el-button size="small" type="primary" plain @click="store.aiDrawerOpen = true">
          <el-icon><MagicStick /></el-icon>
          <span>AI 解读</span>
        </el-button>
      </div>
    </div>

    <!-- 四维构筑健康拆解（v2.4 只读体检，不参与推荐排序） -->
    <div v-if="healthSummary" class="health-pillars-panel">
      <div class="health-pillars-head">
        <div class="health-pillars-meta">
          <span class="hp-title">四维构筑健康拆解</span>
          <span v-if="healthSummary.dataCoveragePct != null" class="hp-sub">
            字段覆盖 {{ healthSummary.dataCoveragePct }}%
          </span>
          <span v-if="healthSummary.blockerCount > 0 && healthSummary.blockerCap != null" class="hp-cap-warn">
            {{ healthSummary.blockerCount }} 项阻断封顶 {{ healthSummary.blockerCap }}
          </span>
          <span class="hp-readonly-hint">仅作体检展示，不参与推荐排序</span>
        </div>
        <el-button link size="small" type="primary" @click="showHealthBreakdown = !showHealthBreakdown">
          {{ showHealthBreakdown ? '收起评分拆解' : '展开评分拆解' }}
        </el-button>
      </div>

      <div class="health-pillars-grid">
        <div
          v-for="pillar in healthSummary.pillars"
          :key="pillar.key"
          class="pillar-card"
          :class="pillar.tone"
        >
          <div class="pillar-top">
            <span class="pillar-name">{{ pillar.label }} <small>({{ pillar.weightPct }}%)</small></span>
            <strong class="pillar-score">{{ pillar.scoreText }}</strong>
          </div>
          <div class="pillar-bar">
            <div class="pillar-bar-fill" :style="{ width: `${Math.max(0, Math.min(100, pillar.score))}%` }" />
          </div>
        </div>
      </div>

      <div v-if="showHealthBreakdown" class="health-breakdown-drawer">
        <div v-if="healthSummary.blockers.length" class="hb-group hb-group--danger">
          <span class="hb-group-label">阻断红线 ({{ healthSummary.blockers.length }})</span>
          <ul class="hb-list">
            <li v-for="(b, idx) in healthSummary.blockers" :key="`${b.code || idx}`">
              <strong>{{ b.title }}</strong><span v-if="b.detail">：{{ b.detail }}</span>
            </li>
          </ul>
        </div>
        <div v-if="healthSummary.defects.length" class="hb-group hb-group--warn">
          <span class="hb-group-label">主要短板 ({{ healthSummary.defects.length }})</span>
          <ul class="hb-list">
            <li v-for="(d, idx) in healthSummary.defects" :key="`${d.code || idx}`">
              <strong>{{ d.title }}</strong><span v-if="d.detail">：{{ d.detail }}</span>
            </li>
          </ul>
        </div>
        <div v-if="healthSummary.opportunities.length" class="hb-group hb-group--info">
          <span class="hb-group-label">可选提升空间 ({{ healthSummary.opportunities.length }})</span>
          <ul class="hb-list">
            <li v-for="(o, idx) in healthSummary.opportunities" :key="`${o.code || idx}`">
              <strong>{{ o.title }}</strong><span v-if="o.detail">：{{ o.detail }}</span>
            </li>
          </ul>
        </div>
        <div v-if="healthSummary.exemptions.length" class="hb-group hb-group--exempt">
          <span class="hb-group-label">机制豁免 ({{ healthSummary.exemptions.length }})</span>
          <ul class="hb-list">
            <li v-for="(ex, idx) in healthSummary.exemptions" :key="`${ex.code || idx}`">
              <strong>{{ ex.title }}</strong><span v-if="ex.detail">：{{ ex.detail }}</span>
            </li>
          </ul>
        </div>
        <div v-if="healthSummary.unknowns.length" class="hb-group hb-group--muted">
          <span class="hb-group-label">未知/未提供字段 ({{ healthSummary.unknowns.length }})</span>
          <ul class="hb-list">
            <li v-for="(u, idx) in healthSummary.unknowns" :key="`${u.code || idx}`">
              <strong>{{ u.title }}</strong><span v-if="u.detail">：{{ u.detail }}</span>
            </li>
          </ul>
        </div>
        <div
          v-if="!healthSummary.blockers.length && !healthSummary.defects.length && !healthSummary.opportunities.length && !healthSummary.exemptions.length && !healthSummary.unknowns.length"
          class="hb-empty"
        >
          当前各项核心指标均达标，暂无明显短板或阻断项。
        </div>
      </div>
    </div>

    <!-- 已识别核心构筑机制条 -->
    <div v-if="activeMechanics.length" class="mechanics-strip">
      <span class="mechanics-strip-title">
        <el-icon><InfoFilled /></el-icon>
        <span>已识别核心机制</span>
      </span>
      <span v-for="mech in activeMechanics.slice(0, 6)" :key="mech.id" class="mech-chip">
        <span class="mech-tag">{{ mech.tag }}</span>
        <strong>{{ mech.name }}</strong>
        <em>{{ mech.detail }}</em>
      </span>
    </div>

    <!-- 常驻召唤物生存防线（仅在存在怕死主/副召唤时自动展示，无额外开关） -->
    <div v-if="minionSurvivalBadges.length" class="minion-survival-strip">
      <span class="minion-strip-title">召唤物生存</span>
      <el-tooltip
        v-for="badge in minionSurvivalBadges"
        :key="badge.key"
        placement="top"
        :show-after="140"
      >
        <template #content>
          <div class="minion-tooltip-lines">{{ badge.tooltip }}</div>
        </template>
        <span class="minion-surv-pill cursor-help" :class="`tone-${badge.statusTone}`">
          <span class="minion-surv-dot" />
          <span class="minion-surv-text">{{ badge.shortText }}</span>
        </span>
      </el-tooltip>
    </div>

    <!-- 4 格核心 KPI（第 3 格四抗卡采用 2x2 横向胶囊 + 容器查询兜底，杜绝窄屏堆叠） -->
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-head">
          <span>{{ dpsCardTitle }}</span>
          <el-tooltip :content="dpsScopeTooltip" placement="top" :show-after="150" effect="dark">
            <el-icon class="kpi-help-icon" tabindex="0" aria-label="计算口径说明"><QuestionFilled /></el-icon>
          </el-tooltip>
        </div>
        <strong class="kpi-val brand">{{ formatCompact(metrics.primaryDps) }}</strong>
        <span class="kpi-foot">
          <template v-if="isMercenaryCarryDps">
            <el-tooltip
              :content="mercenaryDpsBreakdownTooltip"
              placement="bottom"
              :show-after="150"
            >
              <span class="minion-dps-breakdown full-dps-breakdown">
                {{ mercenaryDpsBreakdownShort }}
              </span>
            </el-tooltip>
          </template>
          <template v-else-if="isMultiFullDps">
            <el-tooltip
              :content="fullDpsBreakdownTooltip"
              placement="bottom"
              :show-after="150"
            >
              <span class="minion-dps-breakdown full-dps-breakdown">
                {{ fullDpsBreakdownShort }}
              </span>
            </el-tooltip>
          </template>
          <template v-else-if="metrics.activeDpsField === 'MinionDPS'">
            <el-tooltip
              v-if="minionDisplayCount > 1"
              :content="`单只召唤物 DPS：${Math.round(singleMinionDps).toLocaleString()} × ${minionDisplayCount} 只 = 总 DPS ${Math.round(metrics.primaryDps || 0).toLocaleString()}`"
              placement="bottom"
              :show-after="150"
            >
              <span class="minion-dps-breakdown">
                单只 {{ formatCompact(singleMinionDps) }} × {{ minionDisplayCount }} 只
              </span>
            </el-tooltip>
            <template v-else>
              召唤物 DPS（单只）
            </template>
          </template>
          <template v-else-if="totemDpsBreakdown.isTotemScaled">
            <el-tooltip
              :content="totemDpsBreakdown.tooltip"
              placement="bottom"
              :show-after="150"
            >
              <span class="minion-dps-breakdown">
                {{ totemDpsBreakdown.shortText }}
              </span>
            </el-tooltip>
          </template>
          <template v-else-if="metrics.totalDotDps > metrics.totalDps && metrics.totalDotDps > 0">
            持续伤害为主 · 命中 {{ (metrics.hitChance || 0).toFixed(1) }}%
          </template>
          <template v-else>
            暴击 {{ (metrics.critChance || 0).toFixed(1) }}% · 命中 {{ (metrics.hitChance || 0).toFixed(1) }}%
          </template>
        </span>
      </div>

      <div class="kpi-card">
        <div class="kpi-head"><span>有效生命池（EHP）</span></div>
        <strong class="kpi-val">{{ formatCompact(metrics.ehp) }}</strong>
        <span class="kpi-foot">
          {{ (metrics.chaosInoculation || resistanceProfile?.flags?.chaosInoculation) ? `异灵之体（CI）护盾 ${Math.round(metrics.energyShield || 0).toLocaleString()}` : `生命 ${Math.round(metrics.life || 0).toLocaleString()} / 护盾 ${Math.round(metrics.energyShield || 0).toLocaleString()}` }}
          · 物承伤 {{ formatCompact(metrics.physMaxHit) }}
        </span>
      </div>

      <div class="kpi-card kpi-card--res">
        <div class="kpi-head"><span>四抗状态（已关联机制）</span></div>
        <div class="res-pills">
          <div
            v-for="pill in resistancePills"
            :key="pill.key"
            class="res-pill"
            :class="pill.status"
            :title="pill.note"
          >
            <span class="res-pill-main">
              <span class="r-name">{{ pill.shortName }}</span>
              <span class="r-val">{{ pill.valueText }}</span>
            </span>
            <span class="r-note">{{ pill.badgeText }}</span>
          </div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-head"><span>防线与资源</span></div>
        <strong class="kpi-val">{{ defenseHighlightVal }}</strong>
        <span class="kpi-foot">
          <span :class="{ 'kpi-foot--danger': defenseHighlightIsDanger }">{{ defenseHighlightSub }}</span> · 剩余魔力 {{ Math.round(metrics.manaUnreserved || 0) }}
        </span>
      </div>
    </div>

    <el-alert v-if="report.sourceWarnings?.length" type="warning" :closable="false" show-icon>
      <template #title>角色导出时检测到 {{ report.sourceWarnings.length }} 条注意事项（可能影响局部数值精度）</template>
      <ul class="warn-ul">
        <li v-for="w in report.sourceWarnings" :key="w">{{ w }}</li>
      </ul>
    </el-alert>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import { InfoFilled, MagicStick, QuestionFilled } from '@element-plus/icons-vue'
import { buildTopPriorityActions } from '../../../shared/pobAdvisor.js'
import { usePobAdvisorStore } from './advisorStore.js'
import { formatHealthPillarSummary, formatMinionSurvivalBadges, formatTotemDpsBreakdown, resolveDiagnosticsHeaderVerdict } from './swapHealthDisplay.js'

const store = usePobAdvisorStore()
const showHealthBreakdown = ref(false)

const report = computed(() => store.report)
const summary = computed(() => report.value?.snapshot?.summary || {})
const metrics = computed(() => report.value?.snapshot?.metrics || {})
const diagnostics = computed(() => report.value?.diagnostics || { healthScore: 100, criticalCount: 0, warningCount: 0, findings: [] })
const healthSummary = computed(() => formatHealthPillarSummary(diagnostics.value?.healthModel))
const resistanceProfile = computed(() => diagnostics.value?.resistanceProfile || null)
const activeMechanics = computed(() =>
  (diagnostics.value?.mechanics && diagnostics.value.mechanics.length)
    ? diagnostics.value.mechanics
    : (resistanceProfile.value?.mechanics || [])
)
const minionSurvivalBadges = computed(() => formatMinionSurvivalBadges(report.value?.snapshot))
const topActionCount = computed(() => buildTopPriorityActions(report.value, 3).length)
const headerVerdict = computed(() => resolveDiagnosticsHeaderVerdict(diagnostics.value, healthSummary.value))
const effectiveCriticalCount = computed(() => headerVerdict.value.criticalCount)
const effectiveWarningCount = computed(() => headerVerdict.value.warningCount)

const activeSkillGroups = computed(() =>
  (report.value?.snapshot?.skills || []).filter(g => g.enabled && ((g.activeSkills && g.activeSkills.length) || (g.gems && g.gems.length)))
)

const mainSkillOptions = computed(() => {
  const options = []
  for (const group of activeSkillGroups.value) {
    const subs = Array.isArray(group.activeSkills) && group.activeSkills.length > 0
      ? group.activeSkills
      : [{ index: group.mainActiveSkill || 1, name: group.activeSkillName || group.label, nameZh: group.activeSkillNameZh || group.labelZh }]
    const isMulti = subs.length > 1
    for (const sub of subs) {
      const subName = sub.nameZh || sub.name || group.labelZh || group.label
      const slotPart = group.slotZh ? ` (${group.slotZh})` : ''
      const metaParts = []
      if (group.slotZh) metaParts.push(group.slotZh)
      if (isMulti) metaParts.push(`子技能 #${sub.index}`)
      else if (sub.isItemGranted) metaParts.push('装备自带')
      options.push({
        value: `${group.index}:${sub.index || 1}`,
        groupIndex: group.index,
        mainActiveSkill: sub.index || 1,
        label: `主技能：${subName}${slotPart}`,
        shortLabel: subName,
        meta: metaParts.join(' · ')
      })
    }
  }
  return options
})

const selectedMainSkillKey = computed(() => {
  const gIdx = summary.value.mainSocketGroup || 1
  const aIdx = summary.value.mainActiveSkill || 1
  const key = `${gIdx}:${aIdx}`
  if (mainSkillOptions.value.some(opt => opt.value === key)) return key
  const sameGroup = mainSkillOptions.value.find(opt => opt.groupIndex === gIdx)
  return sameGroup ? sameGroup.value : key
})

const mainSkillPartOptions = computed(() => {
  const rawParts = Array.isArray(summary.value.mainSkillParts) ? summary.value.mainSkillParts : []
  if (rawParts.length <= 1) return []
  return rawParts.map((part, idx) => {
    const partIndex = Number(part?.index) || (idx + 1)
    const rawName = String(part?.name || `Part ${partIndex}`)
    const shortLabel = String(part?.nameZh || rawName)
    return {
      value: partIndex,
      label: `形态：${shortLabel}`,
      shortLabel,
      meta: shortLabel !== rawName ? rawName : ''
    }
  })
})

const selectedMainSkillPart = computed(() => {
  const cur = Number(summary.value.mainSkillPart)
  if (Number.isFinite(cur) && mainSkillPartOptions.value.some(opt => opt.value === cur)) {
    return cur
  }
  return mainSkillPartOptions.value[0]?.value ?? 1
})

const minionDisplayCount = computed(() => {
  const count = Number(metrics.value.minionCount || metrics.value.activeMinionLimit || 1)
  return Number.isFinite(count) && count > 1 ? Math.round(count) : 1
})

const singleMinionDps = computed(() => {
  const explicitSingle = Number(metrics.value.minionDps)
  if (Number.isFinite(explicitSingle) && explicitSingle > 0) return explicitSingle
  const total = Number(metrics.value.primaryDps) || 0
  return minionDisplayCount.value > 0 ? total / minionDisplayCount.value : total
})

const totemDpsBreakdown = computed(() => formatTotemDpsBreakdown(metrics.value, formatCompact))

const fullDpsBreakdownItems = computed(() => {
  const explicit = Array.isArray(metrics.value.fullDpsSkills)
    ? metrics.value.fullDpsSkills.filter(item => item && Number(item.dps) > 0)
    : []
  if (explicit.length > 0) return explicit
  return Array.isArray(metrics.value.skillDps)
    ? metrics.value.skillDps.filter(item => item && Number(item.dps) > 0)
    : []
})

const fullDpsEnabledGroupCount = computed(() => {
  const fromSkills = (report.value?.snapshot?.skills || []).filter(g => g?.enabled && g.includeInFullDPS).length
  return Math.max(fromSkills, Number(metrics.value.fullDpsGroupCount || 0))
})

const isMultiFullDps = computed(() =>
  metrics.value.activeDpsField === 'FullDPS' && fullDpsEnabledGroupCount.value >= 2
)

const isMercenaryCarryDps = computed(() =>
  metrics.value.activeDpsField === 'MercenaryDPS' && Number(metrics.value.mercenaryDps || 0) > 0
)

const heroMainSkillLabel = computed(() => {
  if (isMercenaryCarryDps.value) {
    const mercSkill = metrics.value.mercenarySkillNameZh || metrics.value.mercenarySkillName || ''
    return mercSkill ? `佣兵主 C · ${mercSkill}` : '佣兵主 C'
  }
  return summary.value.mainSkillNameZh || summary.value.mainSkillName
})

const mercenaryDpsBreakdownShort = computed(() => {
  const parts = []
  const mercSkill = metrics.value.mercenarySkillNameZh || metrics.value.mercenarySkillName || ''
  if (mercSkill) parts.push(mercSkill)
  const sup = metrics.value.mercenarySupportSummary || {}
  if (sup.flameLinkFlatAvg > 0) parts.push(`烈焰连接 +${formatCompact(sup.flameLinkFlatAvg)} 火伤`)
  else if (sup.destructiveLinkCritChance > 0) parts.push(`破坏连接 ${sup.destructiveLinkCritChance}% 暴击`)
  const crit = Number(metrics.value.mercenaryCritChance || 0)
  const hit = Number(metrics.value.mercenaryHitChance ?? 100)
  parts.push(`暴击 ${crit.toFixed(1)}% · 命中 ${hit.toFixed(1)}%`)
  return parts.join(' · ')
})

const mercenaryDpsBreakdownTooltip = computed(() => {
  const parts = []
  const mercName = metrics.value.mercenaryName || '佣兵'
  const mercSkill = metrics.value.mercenarySkillNameZh || metrics.value.mercenarySkillName || ''
  parts.push(`主力输出源：${mercName}${mercSkill ? `（${mercSkill}）` : ''}`)
  const sup = metrics.value.mercenarySupportSummary || {}
  if (sup.flameLinkFlatAvg > 0) parts.push(`烈焰连接附加平均火焰点伤 +${Math.round(sup.flameLinkFlatAvg).toLocaleString()}`)
  if (sup.destructiveLinkCritChance > 0) parts.push(`破坏连接传导主手暴击率 ${sup.destructiveLinkCritChance}% / 暴伤 +${sup.destructiveLinkCritMulti || 0}%`)
  if (sup.linkEffectPct > 0) parts.push(`连接技能效果 +${sup.linkEffectPct}%`)
  if (sup.lightRadiusInc > 0) parts.push(`照亮范围 +${sup.lightRadiusInc}%`)
  if (sup.auraEffectInc > 0) parts.push(`玩家光环效果 +${sup.auraEffectInc}%`)
  if (sup.mercMoreDmgPct > 0) parts.push(`传奇武装更多伤害 +${sup.mercMoreDmgPct}%`)
  return parts.join(' · ')
})

const dpsCardTitle = computed(() => {
  if (isMercenaryCarryDps.value) return '有效输出（佣兵主力输出）'
  if (isMultiFullDps.value) return '有效输出（联合总 DPS）'
  return `有效输出（${metrics.value.activeDpsFieldZh || metrics.value.activeDpsField || '综合 DPS'}）`
})

const fullDpsBreakdownShort = computed(() => {
  const items = fullDpsBreakdownItems.value
  if (!items.length) return `已合并 ${fullDpsEnabledGroupCount.value} 个主力技能`
  const head = items.slice(0, 2).map(item => `${item.nameZh || item.name} ${formatCompact(item.dps)}`)
  if (items.length > 2) {
    return `${head.join(' + ')} + 等 ${items.length} 技能`
  }
  return head.join(' + ')
})

const fullDpsBreakdownTooltip = computed(() => {
  const items = fullDpsBreakdownItems.value
  if (!items.length) return `当前联合总 DPS（FullDPS）已合并 ${fullDpsEnabledGroupCount.value} 个技能组。`
  const detail = items
    .map(item => `${item.nameZh || item.name} ${formatCompact(item.dps)}${item.sharePct ? ` (${item.sharePct}%)` : ''}`)
    .join(' + ')
  return `联合总 DPS 构成：${detail}`
})

const dpsScopeTooltip = computed(() => {
  const enemyAssump = (report.value?.assumptions || []).find(a => a?.key === 'enemyIsBoss')
  const isPinnacle = enemyAssump ? enemyAssump.value === 'Pinnacle' : (report.value?.preferences?.scenario !== 'mapping')
  const targetLabel = isPinnacle ? '终局首领（Pinnacle Boss）' : '常规刷图'
  const base = `当前按「${targetLabel}」抗性与减伤口径结合已启用战斗条件计算（可在下方战斗配置面板中切换）。poe.ninja 面板常默认刷图目标、满球或全技能 FullDPS，数值存在差异属正常现象。`
  if (isMercenaryCarryDps.value) {
    return `${mercenaryDpsBreakdownTooltip.value}。所有宝石、天赋、涂油与市集换装试算均按此佣兵有效输出联动评估。${base}`
  }
  if (totemDpsBreakdown.value.isTotemScaled) {
    return `${totemDpsBreakdown.value.scopePrefix}${base}`
  }
  return isMultiFullDps.value ? `${fullDpsBreakdownTooltip.value}。${base}` : base
})

const ringCircumference = Number((2 * Math.PI * 24).toFixed(1))
const ringOffset = computed(() => {
  const score = Math.max(0, Math.min(100, Number(diagnostics.value.healthScore) || 0))
  return Number((ringCircumference * (1 - score / 100)).toFixed(1))
})

const healthTone = computed(() => headerVerdict.value.tone)

const verdictTag = computed(() => headerVerdict.value.verdictTag)

const verdictLine = computed(() => {
  const critTitles = headerVerdict.value.criticalTitles
  const mechNames = activeMechanics.value.slice(0, 2).map(m => m.name)
  const mechPrefix = mechNames.length ? `已自动识别「${mechNames.join('、')}」等防御机制；` : ''
  if (effectiveCriticalCount.value > 0) {
    const titlePart = critTitles.length ? `（${critTitles.slice(0, 2).join('、')}）` : ''
    const label = healthSummary.value ? '关键阻断' : '高优先级红线'
    return `${mechPrefix}当前存在 ${effectiveCriticalCount.value} 项${label}${titlePart}，建议先处理下方首位建议。`
  }
  const n = topActionCount.value
  if (effectiveWarningCount.value > 0) {
    return n > 0
      ? `${mechPrefix}核心抗性与属性均已达标，仅有 ${effectiveWarningCount.value} 项可打磨短板，下方已精选最关键 ${n} 条提升建议。`
      : `${mechPrefix}核心抗性与属性均已达标，仍有 ${effectiveWarningCount.value} 项可打磨短板，可展开下方分组查看明细。`
  }
  return n > 0
    ? `${mechPrefix}核心抗性与属性全部达标，下方已按 PoB 实算综合收益精选最关键 ${n} 条提升建议。`
    : `${mechPrefix}核心抗性与属性全部达标，可展开下方「装备」分组执行市集换装试算。`
})

const resistancePills = computed(() => {
  const els = resistanceProfile.value?.elements
  if (els) {
    return ['fire', 'cold', 'lightning', 'chaos'].map(key => {
      const e = els[key]
      const isCi = key === 'chaos' && (resistanceProfile.value?.flags?.chaosInoculation || metrics.value.chaosInoculation)
      return {
        key,
        shortName: e.shortZh,
        valueText: isCi ? '免疫' : `${Math.round(e.value)}%`,
        badgeText: e.badgeText || (e.status === 'ok' ? '达标' : ''),
        status: e.status || 'ok',
        note: e.noteText || e.exemptionReason || ''
      }
    })
  }
  // Fallback when resistanceProfile is not present
  const m = metrics.value
  const makeEle = (key, shortName, val, max, over) => {
    const v = Math.round(val || 0)
    const mx = Math.round(max || 75)
    const ov = Math.round(over || 0)
    const uncapped = v < mx
    return {
      key,
      shortName,
      valueText: `${v}%`,
      badgeText: uncapped ? `缺 ${Math.ceil(mx - v)}%` : (ov > 0 ? `溢出 +${ov}` : '已满抗'),
      status: uncapped ? 'danger' : 'ok',
      note: `${shortName} ${v}% / ${mx}%`
    }
  }
  const chaosVal = Math.round(m.chaosRes || 0)
  return [
    makeEle('fire', '火抗', m.fireRes, m.fireResMax, m.fireResOverCap),
    makeEle('cold', '冰抗', m.coldRes, m.coldResMax, m.coldResOverCap),
    makeEle('lightning', '闪抗', m.lightningRes, m.lightningResMax, m.lightningResOverCap),
    {
      key: 'chaos',
      shortName: '混抗',
      valueText: m.chaosInoculation ? '免疫' : `${chaosVal}%`,
      badgeText: m.chaosInoculation ? 'CI 生效' : (chaosVal < 0 ? '负混抗' : (chaosVal >= 75 ? '已满抗' : (chaosVal < 40 ? '偏低' : '达标'))),
      status: m.chaosInoculation ? 'exempt' : (chaosVal < 0 ? 'danger' : (chaosVal < 40 ? 'warn' : 'ok')),
      note: m.chaosInoculation ? '异灵之体（CI）已生效' : `混沌抗性 ${chaosVal}%`
    }
  ]
})

const isAcrobaticsActive = computed(() => Boolean(metrics.value.mechanicFlags?.acrobatics))

const defenseHighlightVal = computed(() => {
  const supp = Math.round(metrics.value.spellSuppressionChance || 0)
  const dodge = Math.round(metrics.value.spellDodgeChance || 0)
  const atkBlk = Math.round(metrics.value.attackBlockChance || 0)
  const splBlk = Math.round(metrics.value.spellBlockChance || 0)
  if (isAcrobaticsActive.value || (dodge >= 25 && supp < 25)) return `法躲 ${dodge}%`
  if (supp >= 25) return `法压 ${supp}%`
  if (atkBlk > 0 || splBlk > 0) return `格挡 ${atkBlk}/${splBlk}%`
  return `护甲 ${formatCompact(metrics.value.armour)}`
})

const hasAttrDeficit = computed(() => {
  if ((diagnostics.value.findings || []).some(f => f.category === 'attributes' && f.severity === 'critical')) {
    return true
  }
  const m = metrics.value
  return (
    (Number(m.reqStr) > 0 && Number(m.str) < Number(m.reqStr)) ||
    (Number(m.reqDex) > 0 && Number(m.dex) < Number(m.reqDex)) ||
    (Number(m.reqInt) > 0 && Number(m.int) < Number(m.reqInt))
  )
})

const defenseHighlightIsDanger = computed(() => {
  const supp = Math.round(metrics.value.spellSuppressionChance || 0)
  const dodge = Math.round(metrics.value.spellDodgeChance || 0)
  if (isAcrobaticsActive.value || (dodge >= 25 && supp < 25)) return false
  return supp < 25 && hasAttrDeficit.value
})

const defenseHighlightSub = computed(() => {
  const supp = Math.round(metrics.value.spellSuppressionChance || 0)
  const dodge = Math.round(metrics.value.spellDodgeChance || 0)
  const atkBlk = Math.round(metrics.value.attackBlockChance || 0)
  const splBlk = Math.round(metrics.value.spellBlockChance || 0)
  if (isAcrobaticsActive.value || (dodge >= 25 && supp < 25)) {
    return dodge < 75 ? `差 ${75 - dodge}% 满躲` : `格挡 ${atkBlk}/${splBlk}%`
  }
  if (supp >= 25 && supp < 100) return `差 ${100 - supp}% 满压`
  if (supp >= 100) return `格挡 ${atkBlk}/${splBlk}%`
  return hasAttrDeficit.value ? '属性存在缺口' : '属性需求达标'
})

function formatCompact(value) {
  const n = Number(value) || 0
  if (n >= 1e8) return `${(n / 1e8).toFixed(2)} 亿`
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)} 万`
  return Math.round(n).toLocaleString()
}

function onChangeMainSkill(selectionKey) {
  const [gStr, aStr] = String(selectionKey || '').split(':')
  const groupIndex = Number(gStr)
  const mainActiveSkill = Number(aStr) || 1
  if (!Number.isFinite(groupIndex) || groupIndex < 1) return
  store.recalculate({ mainSocketGroup: groupIndex, mainActiveSkill })
}

function onChangeMainSkillPart(partIndex) {
  const part = Number(partIndex)
  if (!Number.isFinite(part) || part < 1) return
  store.recalculate({ mainSkillPart: Math.floor(part) })
}
</script>

<style scoped lang="less">
.hero-card {
  padding: 18px 20px;
  border: 1px solid var(--border-base);
  border-radius: 10px;
  background: var(--surface-1, var(--bg-primary));
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.hero-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: nowrap;
}
.hero-identity {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
  flex: 1;
}

.score-ring {
  position: relative;
  width: 60px;
  height: 60px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  svg {
    width: 60px;
    height: 60px;
    transform: rotate(-90deg);
  }
  .ring-bg {
    fill: none;
    stroke: var(--surface-hover, var(--border-lighter));
    stroke-width: 5;
  }
  .ring-fg {
    fill: none;
    stroke-width: 5;
    stroke-linecap: round;
    transition: stroke-dashoffset 0.25s ease;
  }
  &.good .ring-fg { stroke: var(--success-color); }
  &.warn .ring-fg { stroke: var(--warning-color); }
  &.danger .ring-fg { stroke: var(--danger-color); }
}
.score-num {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  line-height: 1;
  strong {
    font-family: var(--font-numeric, monospace);
    font-size: 19px;
    font-weight: 700;
    color: var(--text-primary);
  }
  span {
    font-size: 10px;
    color: var(--text-secondary);
    margin-top: 2px;
  }
}

.hero-title-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.hero-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.hero-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
}
.verdict-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 600;
  &.good {
    background: color-mix(in srgb, var(--success-color) 13%, transparent);
    border: 1px solid color-mix(in srgb, var(--success-color) 36%, transparent);
    color: var(--success-color);
  }
  &.warn {
    background: color-mix(in srgb, var(--warning-color) 13%, transparent);
    border: 1px solid color-mix(in srgb, var(--warning-color) 38%, transparent);
    color: var(--warning-color);
  }
  &.danger {
    background: color-mix(in srgb, var(--danger-color) 13%, transparent);
    border: 1px solid color-mix(in srgb, var(--danger-color) 40%, transparent);
    color: var(--danger-color);
  }
}
.meta-pill {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--warning-color) 38%, transparent);
  background: color-mix(in srgb, var(--warning-color) 12%, transparent);
  color: var(--warning-color);
}
.hero-verdict-line {
  margin: 0;
  font-size: 13px;
  color: var(--text-regular);
  line-height: 1.5;
}

.hero-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
  flex-shrink: 0;
}
.skill-select {
  width: 224px;
  &.skill-select--compact {
    width: 204px;
  }
}
.skill-part-select {
  width: 152px;
}
.skill-opt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.skill-opt-name {
  overflow: hidden;
  text-overflow: ellipsis;
}
.skill-opt-meta {
  font-size: 11px;
  color: var(--text-secondary);
  flex-shrink: 0;
}

/* 特殊防御机制条 */
.mechanics-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 9px 12px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--info-color, #709CC6) 9%, transparent);
  border: 1px solid color-mix(in srgb, var(--info-color, #709CC6) 28%, transparent);
}
.mechanics-strip-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--info-color, #709CC6);
  margin-right: 2px;
}
.mech-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  padding: 3px 8px;
  border-radius: 4px;
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);
  font-size: 12px;
  color: var(--text-primary);
  max-width: 100%;
  em {
    font-style: normal;
    color: var(--text-secondary);
    font-size: 11.5px;
  }
}
.mech-tag {
  font-size: 10.5px;
  padding: 0 5px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--brand-color) 15%, transparent);
  color: var(--brand-color);
  font-weight: 600;
}

/* 常驻召唤物生存状态条（极简，颜色只表状态，详情收进悬停提示） */
.minion-survival-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 7px 12px;
  border-radius: 8px;
  background: var(--surface-2, var(--bg-secondary));
  border: 1px solid var(--border-base);
}
.minion-strip-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  flex-shrink: 0;
}
.minion-surv-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
  color: var(--text-primary);
  white-space: nowrap;
  &.tone-good {
    border-color: color-mix(in srgb, var(--success-color) 38%, transparent);
    background: color-mix(in srgb, var(--success-color) 10%, transparent);
    color: var(--success-color);
    .minion-surv-dot { background: var(--success-color); }
  }
  &.tone-warn {
    border-color: color-mix(in srgb, var(--warning-color) 42%, transparent);
    background: color-mix(in srgb, var(--warning-color) 11%, transparent);
    color: var(--warning-color);
    .minion-surv-dot { background: var(--warning-color); }
  }
  &.tone-danger {
    border-color: color-mix(in srgb, var(--danger-color) 45%, transparent);
    background: color-mix(in srgb, var(--danger-color) 12%, transparent);
    color: var(--danger-color);
    .minion-surv-dot { background: var(--danger-color); }
  }
  &.tone-info {
    border-color: color-mix(in srgb, var(--info-color, #709CC6) 40%, transparent);
    background: color-mix(in srgb, var(--info-color, #709CC6) 10%, transparent);
    color: var(--info-color, #709CC6);
    .minion-surv-dot { background: var(--info-color, #709CC6); }
  }
}
.minion-surv-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}
.cursor-help {
  cursor: help;
}
.minion-tooltip-lines {
  white-space: pre-line;
  line-height: 1.5;
  max-width: 340px;
}

/* 4 格核心 KPI：常规宽屏给四抗卡 1.45fr，<= 1120px 自动切换 2x2 */
.kpi-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.45fr) minmax(0, 1fr);
  gap: 12px;
}
.kpi-card {
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  container-type: inline-size;
}
.kpi-card--res {
  padding: 10px 12px;
}
.kpi-head {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-secondary);
}
.kpi-help-icon {
  font-size: 13px;
  color: var(--text-secondary);
  cursor: help;
  opacity: 0.8;
  transition: opacity 0.15s ease, color 0.15s ease;
  &:hover,
  &:focus-visible {
    opacity: 1;
    color: var(--brand-color);
    outline: none;
  }
}
.minion-dps-breakdown {
  border-bottom: 1px dashed color-mix(in srgb, var(--text-secondary) 45%, transparent);
  cursor: help;
}
.full-dps-breakdown {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}
.kpi-val {
  font-family: var(--font-numeric, monospace);
  font-size: 20px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.25;
  white-space: nowrap;
  &.brand { color: var(--brand-color); }
}
.kpi-foot {
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.4;
}
.kpi-foot--danger {
  color: var(--danger-color);
  font-weight: 600;
}

/* 四抗 2x2 横向胶囊 + 容器查询防挤压 */
.res-pills {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  margin-top: 2px;
}
.res-pill {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 5px;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
  min-width: 0;
  line-height: 1.2;
  &.ok {
    border-color: color-mix(in srgb, var(--success-color) 36%, transparent);
    .r-val { color: var(--success-color); }
    .r-note { color: var(--text-secondary); }
  }
  &.exempt {
    border-color: color-mix(in srgb, var(--info-color, #709CC6) 34%, transparent);
    background: color-mix(in srgb, var(--info-color, #709CC6) 9%, var(--surface-1, var(--bg-primary)));
    .r-val { color: var(--text-regular); }
    .r-note { color: var(--info-color, #709CC6); font-weight: 600; }
  }
  &.warn {
    border-color: color-mix(in srgb, var(--warning-color) 38%, transparent);
    background: color-mix(in srgb, var(--warning-color) 10%, var(--surface-1, var(--bg-primary)));
    .r-val { color: var(--warning-color); }
    .r-note { color: var(--warning-color); font-weight: 600; }
  }
  &.danger {
    border-color: color-mix(in srgb, var(--danger-color) 42%, transparent);
    background: color-mix(in srgb, var(--danger-color) 12%, var(--surface-1, var(--bg-primary)));
    .r-val { color: var(--danger-color); }
    .r-note { color: var(--danger-color); font-weight: 600; }
  }
}
.res-pill-main {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
  white-space: nowrap;
}
.r-name {
  font-size: 11px;
  color: var(--text-secondary);
  flex-shrink: 0;
}
.r-val {
  font-family: var(--font-numeric, monospace);
  font-size: 13px;
  font-weight: 700;
  flex-shrink: 0;
}
.r-note {
  font-size: 10.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
@container (max-width: 270px) {
  .res-pill {
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: 5px 7px;
  }
  .r-note { font-size: 10px; }
}
@container (max-width: 190px) {
  .res-pills { grid-template-columns: 1fr; }
}

.meta-pill--grade {
  font-weight: 600;
  &.good {
    border-color: color-mix(in srgb, var(--success-color) 36%, transparent);
    background: color-mix(in srgb, var(--success-color) 11%, transparent);
    color: var(--success-color);
  }
  &.warn {
    border-color: color-mix(in srgb, var(--warning-color) 38%, transparent);
    background: color-mix(in srgb, var(--warning-color) 11%, transparent);
    color: var(--warning-color);
  }
  &.danger {
    border-color: color-mix(in srgb, var(--danger-color) 40%, transparent);
    background: color-mix(in srgb, var(--danger-color) 12%, transparent);
    color: var(--danger-color);
  }
}
.meta-pill--cond {
  border-color: color-mix(in srgb, var(--info-color, #709CC6) 36%, transparent);
  background: color-mix(in srgb, var(--info-color, #709CC6) 10%, transparent);
  color: var(--info-color, #709CC6);
}

.health-pillars-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
}
.health-pillars-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.health-pillars-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
}
.hp-title {
  font-weight: 600;
  color: var(--text-primary);
}
.hp-sub,
.hp-readonly-hint {
  font-size: 11.5px;
  color: var(--text-secondary);
}
.hp-cap-warn {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
  font-weight: 600;
  color: var(--danger-color);
  background: color-mix(in srgb, var(--danger-color) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--danger-color) 35%, transparent);
}
.health-pillars-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.pillar-card {
  padding: 7px 9px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
  display: flex;
  flex-direction: column;
  gap: 5px;
  &.good .pillar-score { color: var(--success-color); }
  &.good .pillar-bar-fill { background: var(--success-color); }
  &.warn .pillar-score { color: var(--warning-color); }
  &.warn .pillar-bar-fill { background: var(--warning-color); }
  &.danger .pillar-score { color: var(--danger-color); }
  &.danger .pillar-bar-fill { background: var(--danger-color); }
}
.pillar-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}
.pillar-name {
  font-size: 11.5px;
  color: var(--text-secondary);
  small {
    font-size: 10px;
    opacity: 0.85;
  }
}
.pillar-score {
  font-family: var(--font-numeric, monospace);
  font-size: 13px;
  font-weight: 700;
}
.pillar-bar {
  height: 4px;
  border-radius: 2px;
  background: var(--surface-hover, var(--border-lighter));
  overflow: hidden;
}
.pillar-bar-fill {
  height: 100%;
  border-radius: 2px;
  transition: width 0.25s ease;
}
.health-breakdown-drawer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--border-base);
  font-size: 12px;
}
.hb-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
  &.hb-group--danger .hb-group-label { color: var(--danger-color); }
  &.hb-group--warn .hb-group-label { color: var(--warning-color); }
  &.hb-group--info .hb-group-label { color: var(--brand-color); }
  &.hb-group--exempt .hb-group-label { color: var(--info-color, #709CC6); }
  &.hb-group--muted .hb-group-label { color: var(--text-secondary); }
}
.hb-group-label {
  font-size: 11.5px;
  font-weight: 600;
}
.hb-list {
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: var(--text-regular);
  line-height: 1.45;
}
.hb-empty {
  color: var(--text-secondary);
  font-size: 12px;
}

.warn-ul { margin: 4px 0 0; padding-left: 18px; font-size: 12px; }

@media (max-width: 1120px) {
  .health-pillars-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .hero-top {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }
  .hero-actions {
    flex-wrap: wrap;
    padding-left: 74px;
  }
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 960px) {
  .hero-actions {
    padding-left: 0;
  }
}
</style>
