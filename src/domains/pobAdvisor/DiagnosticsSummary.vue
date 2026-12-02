<template>
  <section v-if="report" class="summary-section">
    <div class="summary-head">
      <div>
        <h2>
          {{ report.sourceLabel }}
          <span class="sub-meta">Lv.{{ summary.level }} {{ summary.ascendClassNameZh || summary.classNameZh || summary.ascendClassName || summary.className }} · {{ summary.mainSkillNameZh || summary.mainSkillName }}</span>
        </h2>
        <div class="head-badges">
          <el-tag size="small" :type="report.hasSavedConfig ? 'success' : 'info'" effect="plain">
            {{ report.hasSavedConfig ? '已沿用 PoB 完整配置' : '自动配置已生效' }}
          </el-tag>
          <el-tag v-if="report.preservedUserConfig" size="small" type="success" effect="plain">
            已保留本角色战斗配置
          </el-tag>
          <el-tag v-else-if="report.hasCustomCombatConfig" size="small" type="success" effect="plain">
            已保存本角色战斗配置
          </el-tag>
          <el-tag v-if="report.analyzedAt" size="small" type="info" effect="plain">
            {{ report.restoredFromCache ? '已恢复上次分析：' : '分析时间：' }}{{ formatAnalyzedTime(report.analyzedAt) }}
          </el-tag>
          <el-tag v-if="report.hasReferenceBuild" size="small" type="warning" effect="plain">
            已载入参考 PoB 对比
          </el-tag>
        </div>
      </div>
      <div class="head-actions">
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
        <el-button size="small" type="primary" plain @click="store.aiDrawerOpen = true">
          AI 构筑解读 (BYOK)
        </el-button>
      </div>
    </div>

    <!-- 核心 KPI 指标条 -->
    <div class="kpi-grid">
      <div class="kpi-card">
        <span class="kpi-label">有效输出（{{ metrics.activeDpsFieldZh || metrics.activeDpsField }}）</span>
        <strong class="kpi-value accent">{{ formatCompact(metrics.primaryDps) }}</strong>
        <span class="kpi-sub">
          <template v-if="metrics.activeDpsField === 'MinionDPS' && metrics.activeMinionLimit > 0">
            单只召唤物 DPS · 上限 {{ Math.round(metrics.activeMinionLimit) }} 只
          </template>
          <template v-else>
            暴击 {{ (metrics.critChance || 0).toFixed(1) }}% · 命中 {{ (metrics.hitChance || 0).toFixed(1) }}%
          </template>
        </span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">有效生命池（EHP）</span>
        <strong class="kpi-value">{{ formatCompact(metrics.ehp) }}</strong>
        <span class="kpi-sub">
          {{ metrics.chaosInoculation ? `CI 护盾 ${Math.round(metrics.energyShield).toLocaleString()}` : `生命 ${Math.round(metrics.life).toLocaleString()} / 护盾 ${Math.round(metrics.energyShield).toLocaleString()}` }}
          · 物承伤 {{ formatCompact(metrics.physMaxHit) }}
        </span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">元素 / 混沌抗性</span>
        <strong class="kpi-value" :class="{ danger: hasUncappedEle }">
          {{ Math.round(metrics.fireRes) }} / {{ Math.round(metrics.coldRes) }} / {{ Math.round(metrics.lightningRes) }} / {{ metrics.chaosInoculation ? '免疫' : Math.round(metrics.chaosRes) }}%
        </strong>
        <span class="kpi-sub">法压 {{ Math.round(metrics.spellSuppressionChance) }}% · 格挡 {{ Math.round(metrics.attackBlockChance) }}/{{ Math.round(metrics.spellBlockChance) }}%</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">构筑健康度</span>
        <strong class="kpi-value" :class="healthClass">{{ diagnostics.healthScore }} / 100</strong>
        <span class="kpi-sub">
          红线 {{ diagnostics.criticalCount }} · 短板 {{ diagnostics.warningCount }} · 剩余魔力 {{ Math.round(metrics.manaUnreserved) }}
        </span>
      </div>
    </div>

    <!-- 战斗配置 & 光环/瓦尔技能/灵体/幻化守卫 -->
    <div class="assumptions-bar">
      <div class="assumptions-summary">
        <span class="assumptions-title">
          {{ report.hasCustomCombatConfig ? '已保留本角色自定义配置' : '已自动配置' }}（{{ report.assumptions.length }} 项战斗条件 · {{ toggleableSkills.length }} 个光环/辅助技能 · 主技能：{{ summary.mainSkillNameZh || summary.mainSkillName }}）
        </span>
        <el-tag v-if="configuredSpectreCount > 0" size="small" type="success" effect="plain">
          灵体 {{ configuredSpectreCount }} 只
        </el-tag>
        <el-tag v-if="configuredAgItemCount > 0" size="small" type="success" effect="plain">
          幻化守卫 {{ configuredAgItemCount }} 件装
        </el-tag>
        <el-tag
          v-if="(hasSpectreGem && configuredSpectreCount === 0) || (hasAgGem && configuredAgItemCount === 0)"
          size="small"
          type="warning"
          effect="plain"
          class="clickable-tag"
          @click="showAuraConfig = true"
        >
          检测到{{ hasSpectreGem && hasAgGem ? '灵体/幻化守卫' : (hasSpectreGem ? '灵体' : '幻化守卫') }}技能，点此配置加成
        </el-tag>
        <el-button link size="small" type="primary" @click="showAuraConfig = !showAuraConfig">
          {{ showAuraConfig ? '收起光环、灵体与战斗配置 ▲' : '调整光环 / 灵体 / 幻化守卫与战斗配置 ▼' }}
        </el-button>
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
      </div>

      <template v-if="showAuraConfig">
        <!-- 光环 / 魔力保留 / 瓦尔技能开关 -->
        <div v-if="toggleableSkills.length" class="aura-panel">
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

        <!-- 魔力保留明细（核对启蒙/保留效能减免） -->
        <div v-if="manaReservations.length" class="reservation-panel">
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
        <div class="minion-panel">
          <div class="minion-panel-head">
            <div class="sub-panel-title no-mb">
              灵体（Spectres）与幻化守卫（Animate Guardian）配置（光环、暴伤、护体、减抗等将直接计入 PoB；点右侧立即重算，或直接点顶部「一键智能诊断」也会自动保留并生效）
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
        <div class="config-chips-wrap">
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
      </template>
    </div>

    <!-- 短板与红线体检 -->
    <div class="findings-list">
      <div
        v-for="(item, idx) in visibleFindings"
        :key="idx"
        class="finding-row"
        :class="`sev-${item.severity}`"
      >
        <el-tag
          size="small"
          :type="item.severity === 'critical' ? 'danger' : (item.severity === 'warning' ? 'warning' : 'success')"
        >
          {{ item.severity === 'critical' ? '严重红线' : (item.severity === 'warning' ? '优化短板' : '已达标') }}
        </el-tag>
        <div class="finding-body">
          <strong>{{ item.title }}</strong>
          <span class="finding-detail">{{ item.detail }}</span>
          <span v-if="item.suggestion" class="finding-tip">建议：{{ item.suggestion }}</span>
        </div>
      </div>
      <el-button
        v-if="okFindingsCount > 0"
        link
        size="small"
        @click="showOkFindings = !showOkFindings"
      >
        {{ showOkFindings ? '收起已达标项' : `展开 ${okFindingsCount} 项已达标体检结果` }}
      </el-button>
    </div>

    <el-alert v-if="report.sourceWarnings?.length" type="warning" :closable="false" show-icon class="mt-12">
      <template #title>角色导出时检测到 {{ report.sourceWarnings.length }} 条注意事项（可能影响局部数值精度）</template>
      <ul class="warn-ul">
        <li v-for="w in report.sourceWarnings" :key="w">{{ w }}</li>
      </ul>
    </el-alert>
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import {
  ANIMATE_GUARDIAN_GLOVE_VAAL_CURSES,
  ANIMATE_GUARDIAN_PRESETS,
  ANIMATE_GUARDIAN_SLOTS,
  SPECTRE_CATALOG
} from '../../../shared/pobAdvisor.js'
import { usePobAdvisorStore } from './advisorStore.js'

const store = usePobAdvisorStore()
const showOkFindings = ref(false)
const showAuraConfig = ref(false)

const report = computed(() => store.report)
const summary = computed(() => report.value?.snapshot?.summary || {})
const metrics = computed(() => report.value?.snapshot?.metrics || {})
const manaReservations = computed(() => report.value?.snapshot?.manaReservations || [])
const toggleableSkills = computed(() => report.value?.toggleableSkills || [])
const diagnostics = computed(() => report.value?.diagnostics || { healthScore: 100, criticalCount: 0, warningCount: 0, findings: [] })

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

const minionDirty = computed(() => store.isMinionDraftDirty)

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

// If mana reservation overflows, automatically expand the aura toggle panel so the player can immediately fix it
watch(() => report.value?.sessionId, () => {
  if ((report.value?.snapshot?.metrics?.manaUnreserved ?? 0) < 0 && toggleableSkills.value.length) {
    showAuraConfig.value = true
  }
})

const activeSkillGroups = computed(() =>
  (report.value?.snapshot?.skills || []).filter(g => g.enabled && g.gems?.length)
)

const hasUncappedEle = computed(() =>
  metrics.value.fireRes < (metrics.value.fireResMax || 75) ||
  metrics.value.coldRes < (metrics.value.coldResMax || 75) ||
  metrics.value.lightningRes < (metrics.value.lightningResMax || 75)
)

const healthClass = computed(() => {
  const s = diagnostics.value.healthScore
  if (s >= 85) return 'good'
  if (s >= 60) return 'warn'
  return 'danger'
})

const okFindingsCount = computed(() =>
  diagnostics.value.findings.filter(f => f.severity === 'ok').length
)

const visibleFindings = computed(() =>
  diagnostics.value.findings.filter(f => showOkFindings.value || f.severity !== 'ok')
)

function formatAnalyzedTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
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
  // PoB Data/Gems.lua: enableGlobal1 = Vaal skill (0% reservation), enableGlobal2 = regular aura/skill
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
.summary-section {
  margin-top: 18px;
  padding: 20px 22px;
  border: 1px solid var(--border-base);
  border-radius: 10px;
  background: var(--bg-primary);
}
.summary-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;
  h2 { margin: 0 0 6px; font-size: 16px; }
}
.sub-meta {
  font-size: 13px;
  font-weight: 400;
  color: var(--text-secondary);
  margin-left: 8px;
}
.head-badges, .head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.skill-select { width: 240px; }
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 14px;
}
.kpi-card {
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--bg-secondary);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.kpi-label { font-size: 12px; color: var(--text-secondary); }
.kpi-value { font-size: 19px; font-weight: 700; color: var(--text-primary); }
.kpi-value.accent { color: var(--el-color-primary); }
.kpi-value.good { color: var(--el-color-success); }
.kpi-value.warn { color: var(--el-color-warning); }
.kpi-value.danger { color: var(--el-color-danger); }
.kpi-sub { font-size: 11.5px; color: var(--text-secondary); }

.assumptions-bar {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-base);
  margin-bottom: 14px;
}
.assumptions-summary {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.assumptions-title { font-size: 12.5px; color: var(--text-secondary); }
.recalc-hint { font-size: 12px; color: var(--el-color-primary); }
.sub-panel-title { font-size: 12px; color: var(--text-secondary); margin-bottom: 8px; }
.sub-panel-title.no-mb { margin-bottom: 0; }
.clickable-tag { cursor: pointer; }
.aura-panel, .reservation-panel, .minion-panel, .config-chips-wrap {
  padding-top: 10px;
  border-top: 1px solid var(--border-base);
}
.minion-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.minion-panel-head {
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
  background: var(--bg-primary);
  border: 1px solid var(--border-base);
}
.minion-row-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.ag-title-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
}
.minion-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}
.preset-btns {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.spectre-select {
  width: 100%;
}
.ag-slots-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 8px;
}
.ag-slots-grid.disabled {
  opacity: 0.6;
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
.ag-slot-select {
  width: 100%;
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
  background: var(--bg-primary);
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
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 8px;
}
.aura-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--bg-primary);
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

.findings-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.finding-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--bg-secondary);
}
.finding-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 13px;
}
.finding-detail { color: var(--text-secondary); font-size: 12.5px; }
.finding-tip { color: var(--el-color-primary); font-size: 12px; }
.mt-12 { margin-top: 12px; }
.warn-ul { margin: 4px 0 0; padding-left: 18px; font-size: 12px; }
@media (max-width: 980px) {
  .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
