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
              Lv.{{ summary.level }} {{ summary.ascendClassNameZh || summary.classNameZh || summary.ascendClassName || summary.className }} · {{ summary.mainSkillNameZh || summary.mainSkillName }}
            </h2>
            <span class="verdict-pill" :class="healthTone">{{ verdictTag }}</span>
            <span v-if="report.hasReferenceBuild" class="meta-pill">已载入参考 PoB</span>
          </div>
          <p class="hero-verdict-line">{{ verdictLine }}</p>
        </div>
      </div>

      <div class="hero-actions">
        <el-select
          :model-value="summary.mainSocketGroup"
          size="small"
          class="skill-select"
          :disabled="store.recalculating"
          @change="onChangeMainSkill"
        >
          <el-option
            v-for="group in activeSkillGroups"
            :key="group.index"
            :label="`主技能：${group.labelZh || group.label}${group.slotZh ? ` (${group.slotZh})` : ''}`"
            :value="group.index"
          />
        </el-select>
        <el-button
          size="small"
          :type="store.auraConfigOpen ? 'primary' : 'default'"
          :plain="store.auraConfigOpen"
          @click="store.auraConfigOpen = !store.auraConfigOpen"
        >
          <el-icon><Operation /></el-icon>
          <span>光环与战斗配置</span>
          <span v-if="needsMinionAttention" class="attention-dot" />
        </el-button>
        <el-button size="small" type="primary" plain @click="store.aiDrawerOpen = true">
          <el-icon><MagicStick /></el-icon>
          <span>AI 解读</span>
        </el-button>
      </div>
    </div>

    <!-- 已识别特殊防御机制条 -->
    <div v-if="activeMechanics.length" class="mechanics-strip">
      <span class="mechanics-strip-title">
        <el-icon><InfoFilled /></el-icon>
        <span>已识别特殊防御机制</span>
      </span>
      <span v-for="mech in activeMechanics" :key="mech.id" class="mech-chip">
        <span class="mech-tag">{{ mech.tag }}</span>
        <strong>{{ mech.name }}</strong>
        <em>{{ mech.detail }}</em>
      </span>
    </div>

    <!-- 4 格核心 KPI（第 3 格四抗卡采用 2x2 横向胶囊 + 容器查询兜底，杜绝窄屏堆叠） -->
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-head">
          <span>有效输出（{{ metrics.activeDpsFieldZh || metrics.activeDpsField }}）</span>
        </div>
        <strong class="kpi-val brand">{{ formatCompact(metrics.primaryDps) }}</strong>
        <span class="kpi-foot">
          <template v-if="metrics.activeDpsField === 'MinionDPS' && metrics.activeMinionLimit > 0">
            单只召唤物 DPS · 上限 {{ Math.round(metrics.activeMinionLimit) }} 只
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
          {{ metrics.chaosInoculation ? `CI 护盾 ${Math.round(metrics.energyShield || 0).toLocaleString()}` : `生命 ${Math.round(metrics.life || 0).toLocaleString()} / 护盾 ${Math.round(metrics.energyShield || 0).toLocaleString()}` }}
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

    <!-- 可展开的光环 / 保留明细 / 灵体 / 幻化守卫 / 战斗条件配置区 -->
    <div v-if="store.auraConfigOpen" class="config-drawer-box">
      <div class="config-drawer-head">
        <div class="config-drawer-meta">
          <span class="config-drawer-title">
            {{ report.hasCustomCombatConfig ? '已保留本角色自定义战斗配置' : (report.hasSavedConfig ? '已沿用 PoB 完整配置' : '自动推导战斗配置') }}
            （{{ report.assumptions.length }} 项战斗条件 · {{ toggleableSkills.length }} 个光环/辅助技能）
          </span>
          <el-tag v-if="configuredSpectreCount > 0" size="small" type="success" effect="plain">
            灵体 {{ configuredSpectreCount }} 只
          </el-tag>
          <el-tag v-if="configuredAgItemCount > 0" size="small" type="success" effect="plain">
            幻化守卫 {{ configuredAgItemCount }} 件装
          </el-tag>
        </div>
        <div class="config-drawer-actions">
          <el-button
            v-if="report.hasCustomCombatConfig"
            link
            size="small"
            type="info"
            :disabled="store.recalculating || store.analyzing"
            @click="onResetCombatConfig"
          >
            重置为自动配置
          </el-button>
          <el-button link size="small" type="primary" @click="store.auraConfigOpen = false">
            收起配置
          </el-button>
        </div>
      </div>

      <!-- 光环 / 魔力保留 / 瓦尔技能开关 -->
      <div v-if="toggleableSkills.length" class="config-sub-panel">
        <div class="sub-panel-title">光环、保留与瓦尔技能开关（关闭未常驻光环或切换“仅用瓦尔”即可避免误报爆蓝）</div>
        <div class="aura-grid">
          <div v-for="sk in toggleableSkills" :key="sk.key" class="aura-item">
            <div class="aura-meta">
              <strong>{{ sk.nameZh || sk.name }}</strong>
              <span class="aura-slot">{{ sk.slotZh || '未装备' }} · {{ sk.level }}/{{ sk.quality }}</span>
              <el-tag v-if="sk.isVaal" size="small" type="warning" effect="plain">瓦尔</el-tag>
              <el-tag v-else-if="sk.isReservation" size="small" type="info" effect="plain">保留</el-tag>
            </div>
            <div class="aura-control">
              <el-radio-group
                v-if="sk.isVaal"
                :model-value="sk.mode"
                size="small"
                :disabled="store.recalculating"
                @change="mode => onChangeVaalSkillMode(sk, mode)"
              >
                <el-radio-button value="vaalOnly">仅用瓦尔</el-radio-button>
                <el-radio-button value="both">常驻+瓦尔</el-radio-button>
                <el-radio-button value="normalOnly">仅常驻</el-radio-button>
                <el-radio-button value="off">关闭</el-radio-button>
              </el-radio-group>
              <el-switch
                v-else
                :model-value="sk.enabled"
                size="small"
                :disabled="store.recalculating"
                active-text="开启"
                inactive-text="关闭"
                @change="val => onToggleSkill(sk, val)"
              />
            </div>
          </div>
        </div>
      </div>

      <!-- 魔力保留明细 -->
      <div v-if="manaReservations.length" class="config-sub-panel">
        <div class="sub-panel-title">
          PoB 魔力保留实算明细（总魔力 {{ Math.round(metrics.mana || 0) }} · 已保留 {{ Math.round(metrics.manaReservedPct || 0) }}% · 剩余 {{ Math.round(metrics.manaUnreserved || 0) }} · 全局保留效能 +{{ Math.round(metrics.manaEfficiency || 0) }}%）
        </div>
        <div class="reservation-list">
          <div v-for="(row, idx) in manaReservations" :key="idx" class="reservation-row">
            <strong>{{ row.skillNameZh || row.skillName }}</strong>
            <span class="res-detail">
              基础 {{ row.base }}
              <template v-if="row.mult"> · 辅助/启蒙 {{ row.mult }}</template>
              <template v-if="row.inc"> · 增减 {{ row.inc }}</template>
              <template v-if="row.efficiency"> · 保留效能 {{ row.efficiency }}</template>
              <template v-if="row.efficiencyMore"> · 更多效能 {{ row.efficiencyMore }}</template>
            </span>
            <el-tag size="small" type="info" effect="plain">实扣 {{ row.total }}</el-tag>
          </div>
        </div>
      </div>

      <!-- 灵体与幻化守卫配置 -->
      <div class="config-sub-panel minion-panel">
        <div class="minion-panel-head">
          <div class="sub-panel-title no-mb">
            灵体（Spectres）与幻化守卫（Animate Guardian）配置（光环、暴伤、护体、减抗等将直接计入 PoB）
          </div>
          <el-button
            size="small"
            type="primary"
            :disabled="store.recalculating || store.analyzing || !minionDirty"
            @click="applyMinionConfig"
          >
            {{ minionDirty ? '应用灵体与守卫配置并重算 PoB' : '当前配置已生效' }}
          </el-button>
        </div>

        <div class="minion-block">
          <div class="minion-row-head">
            <span class="minion-label">携带灵体（可多选，最多 8 只）</span>
            <div class="preset-btns">
              <el-button link size="small" type="primary" @click="applySpectrePreset('support3')">
                常用辅助3件套（守护野龟+森林猛虎+运势之魂）
              </el-button>
              <el-button link size="small" @click="applySpectrePreset('clear')">清空灵体</el-button>
            </div>
          </div>
          <el-select
            v-model="store.minionDraft.spectres"
            multiple
            filterable
            clearable
            collapse-tags-tooltip
            :multiple-limit="8"
            size="small"
            class="spectre-select"
            placeholder="搜索或选择灵体（如：守护野龟、森林猛虎、运势之魂、苦痛尊师…）"
            :disabled="store.recalculating || store.analyzing"
          >
            <el-option-group label="辅助光环 / 增益灵体">
              <el-option
                v-for="sp in supportSpectres"
                :key="sp.id"
                :label="sp.nameZh"
                :value="sp.id"
              >
                <div class="opt-row">
                  <span>{{ sp.nameZh }}</span>
                  <span class="opt-desc">{{ sp.summary }}</span>
                </div>
              </el-option>
            </el-option-group>
            <el-option-group label="主力输出灵体">
              <el-option
                v-for="sp in dpsSpectres"
                :key="sp.id"
                :label="sp.nameZh"
                :value="sp.id"
              >
                <div class="opt-row">
                  <span>{{ sp.nameZh }}</span>
                  <span class="opt-desc">{{ sp.summary }}</span>
                </div>
              </el-option>
            </el-option-group>
          </el-select>
        </div>

        <div class="minion-block">
          <div class="minion-row-head">
            <div class="ag-title-wrap">
              <span class="minion-label">幻化守卫装备</span>
              <el-switch
                v-model="store.minionDraft.animateGuardian.enabled"
                size="small"
                active-text="已启用"
                inactive-text="未启用"
                :disabled="store.recalculating || store.analyzing"
              />
            </div>
            <div class="preset-btns">
              <el-button
                v-for="preset in ANIMATE_GUARDIAN_PRESETS"
                :key="preset.id"
                link
                size="small"
                :type="preset.id === 'clear' ? 'default' : 'primary'"
                @click="applyAgPreset(preset)"
              >
                {{ preset.label }}
              </el-button>
            </div>
          </div>

          <div class="ag-slots-grid" :class="{ disabled: !store.minionDraft.animateGuardian.enabled }">
            <div v-for="slot in ANIMATE_GUARDIAN_SLOTS" :key="slot.slotName" class="ag-slot-item">
              <span class="ag-slot-label">{{ slot.label }}</span>
              <el-select
                v-model="store.minionDraft.animateGuardian.items[slot.slotName]"
                clearable
                filterable
                size="small"
                class="ag-slot-select"
                placeholder="未穿戴"
                :disabled="store.recalculating || store.analyzing || !store.minionDraft.animateGuardian.enabled"
              >
                <el-option
                  v-for="item in slot.items"
                  :key="item.id"
                  :label="item.nameZh"
                  :value="item.id"
                >
                  <div class="opt-row">
                    <span>{{ item.nameZh }}</span>
                    <span class="opt-desc">{{ item.summary }}</span>
                  </div>
                </el-option>
              </el-select>
            </div>
            <div class="ag-slot-item">
              <span class="ag-slot-label">手套瓦尔基底（击中诅咒）</span>
              <el-select
                v-model="store.minionDraft.animateGuardian.gloveVaalCurse"
                clearable
                filterable
                size="small"
                class="ag-slot-select"
                placeholder="无瓦尔击中诅咒"
                :disabled="store.recalculating || store.analyzing || !store.minionDraft.animateGuardian.enabled"
              >
                <el-option
                  v-for="curse in ANIMATE_GUARDIAN_GLOVE_VAAL_CURSES"
                  :key="curse.id"
                  :label="curse.nameZh"
                  :value="curse.id"
                />
              </el-select>
            </div>
          </div>
        </div>
      </div>

      <!-- 战斗条件开关 -->
      <div class="config-sub-panel">
        <div class="sub-panel-title">战斗条件假设（点击即可切换并重算）</div>
        <div class="assumptions-chips">
          <el-check-tag
            v-for="item in report.assumptions"
            :key="item.key"
            :checked="item.type === 'select' ? item.value === 'Pinnacle' : Boolean(item.value)"
            :title="item.reason"
            @change="() => onToggleAssumption(item)"
          >
            {{ item.label }}
          </el-check-tag>
        </div>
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
import { computed, watch } from 'vue'
import { InfoFilled, MagicStick, Operation } from '@element-plus/icons-vue'
import {
  ANIMATE_GUARDIAN_GLOVE_VAAL_CURSES,
  ANIMATE_GUARDIAN_PRESETS,
  ANIMATE_GUARDIAN_SLOTS,
  SPECTRE_CATALOG
} from '../../../shared/pobAdvisor.js'
import { usePobAdvisorStore } from './advisorStore.js'

const store = usePobAdvisorStore()

const report = computed(() => store.report)
const summary = computed(() => report.value?.snapshot?.summary || {})
const metrics = computed(() => report.value?.snapshot?.metrics || {})
const manaReservations = computed(() => report.value?.snapshot?.manaReservations || [])
const toggleableSkills = computed(() => report.value?.toggleableSkills || [])
const diagnostics = computed(() => report.value?.diagnostics || { healthScore: 100, criticalCount: 0, warningCount: 0, findings: [] })
const resistanceProfile = computed(() => diagnostics.value?.resistanceProfile || null)
const activeMechanics = computed(() => resistanceProfile.value?.mechanics || diagnostics.value?.mechanics || [])

const supportSpectres = SPECTRE_CATALOG.filter(s => s.role !== 'dps')
const dpsSpectres = SPECTRE_CATALOG.filter(s => s.role === 'dps')

const configuredSpectreCount = computed(() => (report.value?.minionConfig?.spectres || []).length)
const configuredAgItemCount = computed(() => {
  const ag = report.value?.minionConfig?.animateGuardian
  if (!ag?.enabled) return 0
  const itemCount = Object.values(ag.items || {}).filter(Boolean).length
  if (itemCount > 0) return itemCount
  return ag.gloveVaalCurse ? 1 : 0
})

const hasSpectreGem = computed(() =>
  (report.value?.snapshot?.skills || []).some(g =>
    g.enabled && (g.gems || []).some(gem => gem.enabled && /^Raise Spectre/i.test(gem.name || ''))
  )
)

const hasAgGem = computed(() =>
  (report.value?.snapshot?.skills || []).some(g =>
    g.enabled && (g.gems || []).some(gem => gem.enabled && /^Animate Guardian/i.test(gem.name || ''))
  )
)

const needsMinionAttention = computed(() =>
  (hasSpectreGem.value && configuredSpectreCount.value === 0) ||
  (hasAgGem.value && configuredAgItemCount.value === 0)
)

const minionDirty = computed(() => store.isMinionDraftDirty)

watch(() => report.value?.sessionId, () => {
  if ((report.value?.snapshot?.metrics?.manaUnreserved ?? 0) < 0 && toggleableSkills.value.length) {
    store.auraConfigOpen = true
  }
})

const activeSkillGroups = computed(() =>
  (report.value?.snapshot?.skills || []).filter(g => g.enabled && g.gems?.length)
)

const ringCircumference = Number((2 * Math.PI * 24).toFixed(1))
const ringOffset = computed(() => {
  const score = Math.max(0, Math.min(100, Number(diagnostics.value.healthScore) || 0))
  return Number((ringCircumference * (1 - score / 100)).toFixed(1))
})

const healthTone = computed(() => {
  if (diagnostics.value.criticalCount > 0 || diagnostics.value.healthScore < 60) return 'danger'
  if (diagnostics.value.warningCount > 0 || diagnostics.value.healthScore < 85) return 'warn'
  return 'good'
})

const verdictTag = computed(() => {
  if (diagnostics.value.criticalCount > 0) return `存在 ${diagnostics.value.criticalCount} 项严重红线`
  if (diagnostics.value.warningCount > 0) return `0 红线 · ${diagnostics.value.warningCount} 项待优化`
  return '构筑健康 · 0 红线'
})

const verdictLine = computed(() => {
  const critFindings = (diagnostics.value.findings || []).filter(f => f.severity === 'critical')
  const mechNames = activeMechanics.value.slice(0, 2).map(m => m.name)
  const mechPrefix = mechNames.length ? `已自动识别「${mechNames.join('、')}」等防御机制；` : ''
  if (critFindings.length) {
    return `${mechPrefix}当前存在 ${critFindings.length} 项高优先级红线（${critFindings.slice(0, 2).map(f => f.title).join('、')}），建议先处理下方首位建议。`
  }
  if (diagnostics.value.warningCount > 0) {
    return `${mechPrefix}核心抗性与属性均已达标，仅有 ${diagnostics.value.warningCount} 项可打磨短板，下方已精选最关键 3 条提升建议。`
  }
  return `${mechPrefix}核心抗性与属性全部达标，下方已按 PoB 实算综合收益精选最关键 3 条提升建议。`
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
      note: m.chaosInoculation ? '混沌免疫（CI）已生效' : `混沌抗性 ${chaosVal}%`
    }
  ]
})

const defenseHighlightVal = computed(() => {
  const supp = Math.round(metrics.value.spellSuppressionChance || 0)
  const atkBlk = Math.round(metrics.value.attackBlockChance || 0)
  const splBlk = Math.round(metrics.value.spellBlockChance || 0)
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

const defenseHighlightIsDanger = computed(() =>
  Math.round(metrics.value.spellSuppressionChance || 0) < 25 && hasAttrDeficit.value
)

const defenseHighlightSub = computed(() => {
  const supp = Math.round(metrics.value.spellSuppressionChance || 0)
  const atkBlk = Math.round(metrics.value.attackBlockChance || 0)
  const splBlk = Math.round(metrics.value.spellBlockChance || 0)
  if (supp >= 25 && supp < 100) return `差 ${100 - supp}% 满压`
  if (supp >= 100) return `格挡 ${atkBlk}/${splBlk}%`
  return hasAttrDeficit.value ? '属性存在缺口' : '属性需求达标'
})

function applySpectrePreset(kind) {
  if (kind === 'clear') {
    store.minionDraft.spectres = []
    return
  }
  if (kind === 'support3') {
    store.minionDraft.spectres = [
      'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TurtleHigh',
      'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TigerHigh',
      'Metadata/Monsters/LeagueAzmeri/SpecialCorpses/KudukuHigh'
    ]
  }
}

function applyAgPreset(preset) {
  for (const slot of ANIMATE_GUARDIAN_SLOTS) {
    store.minionDraft.animateGuardian.items[slot.slotName] = preset.items?.[slot.slotName] || ''
  }
  store.minionDraft.animateGuardian.gloveVaalCurse = preset.gloveVaalCurse || ''
  store.minionDraft.animateGuardian.enabled = preset.id !== 'clear'
}

function applyMinionConfig() {
  if (store.recalculating || store.analyzing) return
  store.recalculate({
    minionConfig: store.buildCleanMinionDraft()
  })
}

function formatCompact(value) {
  const n = Number(value) || 0
  if (n >= 1e8) return `${(n / 1e8).toFixed(2)} 亿`
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)} 万`
  return Math.round(n).toLocaleString()
}

function onChangeMainSkill(groupIndex) {
  store.recalculate({ mainSocketGroup: groupIndex })
}

function onResetCombatConfig() {
  if (store.recalculating) return
  store.recalculate({ resetCombatConfig: true })
}

function onToggleSkill(sk, enabled) {
  if (store.recalculating) return
  store.recalculate({
    skillOverrides: [{
      groupIndex: sk.groupIndex,
      gemIndex: sk.gemIndex,
      enabled: Boolean(enabled),
      enableGlobal1: Boolean(enabled),
      enableGlobal2: false
    }]
  })
}

function onChangeVaalSkillMode(sk, mode) {
  if (store.recalculating) return
  const map = {
    vaalOnly: { enabled: true, enableGlobal1: true, enableGlobal2: false },
    both: { enabled: true, enableGlobal1: true, enableGlobal2: true },
    normalOnly: { enabled: true, enableGlobal1: false, enableGlobal2: true },
    off: { enabled: false, enableGlobal1: false, enableGlobal2: false }
  }
  const cfg = map[mode] || map.off
  store.recalculate({
    skillOverrides: [{
      groupIndex: sk.groupIndex,
      gemIndex: sk.gemIndex,
      ...cfg
    }]
  })
}

function onToggleAssumption(item) {
  if (store.recalculating) return
  if (item.key === 'enemyIsBoss') {
    const nextScenario = item.value === 'Pinnacle' ? 'mapping' : 'pinnacle'
    store.recalculate({
      preferences: { scenario: nextScenario },
      configOverrides: { enemyIsBoss: nextScenario === 'pinnacle' ? 'Pinnacle' : 'None' }
    })
    return
  }
  if (item.key === 'multiplierWitheredStackCount') {
    store.recalculate({
      configOverrides: { multiplierWitheredStackCount: item.value ? 0 : (item.numericOn || 10) }
    })
    return
  }
  store.recalculate({
    configOverrides: { [item.key]: !item.value }
  })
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
  width: 205px;
}
.attention-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warning-color);
  margin-left: 4px;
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
  font-size: 12px;
  color: var(--text-secondary);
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

/* 可折叠战斗配置抽屉箱 */
.config-drawer-box {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
}
.config-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.config-drawer-meta,
.config-drawer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.config-drawer-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}
.config-sub-panel {
  padding-top: 10px;
  border-top: 1px solid var(--border-base);
}
.sub-panel-title { font-size: 12px; color: var(--text-secondary); margin-bottom: 8px; }
.sub-panel-title.no-mb { margin-bottom: 0; }
.minion-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.minion-panel-head,
.minion-row-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.minion-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);
}
.ag-title-wrap,
.preset-btns {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.minion-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}
.spectre-select,
.ag-slot-select {
  width: 100%;
}
.ag-slots-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 8px;
  &.disabled { opacity: 0.6; }
}
.ag-slot-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ag-slot-label {
  font-size: 11.5px;
  color: var(--text-secondary);
}
.opt-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.opt-desc {
  font-size: 11.5px;
  color: var(--text-secondary);
}
.reservation-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.reservation-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);
  font-size: 12.5px;
}
.res-detail {
  flex: 1;
  color: var(--text-secondary);
  font-size: 12px;
}
.aura-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 8px;
}
.aura-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);
}
.aura-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12.5px;
}
.aura-slot { font-size: 11.5px; color: var(--text-secondary); }
.aura-control { flex-shrink: 0; }
.assumptions-chips {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.warn-ul { margin: 4px 0 0; padding-left: 18px; font-size: 12px; }

@media (max-width: 1120px) {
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
  .aura-grid {
    grid-template-columns: 1fr;
  }
}
</style>
