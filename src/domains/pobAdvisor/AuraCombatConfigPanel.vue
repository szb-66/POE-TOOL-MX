<template>
  <el-collapse
    v-if="report"
    ref="panelRef"
    v-model="activePanelNames"
    class="aura-config-card"
    :class="{ open: store.auraConfigOpen }"
  >
    <el-collapse-item name="aura-config" class="aura-config-item">
      <template #title>
        <div class="aura-config-trigger">
          <div class="aura-trigger-left">
            <span class="config-icon-box" aria-hidden="true">
              <el-icon><Operation /></el-icon>
            </span>
            <span class="aura-title">光环与战斗配置</span>
            <span v-if="summary.needsMinionAttention" class="attention-dot" title="检测到灵体或幻化守卫技能尚未配置" />
          </div>

          <div class="aura-summary-strip">
            <span v-if="summary.hasManaOverflow" class="summary-pill danger">魔力保留溢出</span>
            <span
              v-if="summary.auraText"
              class="summary-pill aura"
              :title="summary.auraFullText"
            >
              {{ summary.auraText }}
            </span>
            <span v-else-if="summary.isEmptyFallback" class="aura-fallback-text">
              {{ summary.fallbackText }}
            </span>

            <span
              v-for="pill in summary.conditionPills"
              :key="pill.key"
              class="summary-pill"
              :class="pill.tone"
            >
              {{ pill.label }}
            </span>
            <span
              v-if="summary.extraConditionCount > 0"
              class="summary-pill neutral"
              :title="summary.extraConditionLabels.join(' / ')"
            >
              +{{ summary.extraConditionCount }}
            </span>
            <span
              v-if="summary.fullDpsBadgeText"
              class="summary-pill info"
              :title="summary.fullDpsBadgeTitle"
            >
              {{ summary.fullDpsBadgeText }}
            </span>
            <span v-if="summary.needsMercenaryAttention" class="summary-pill warn">
              佣兵待配
            </span>
            <span v-else-if="summary.needsMinionAttention" class="summary-pill warn">
              灵体/守卫待配
            </span>
            <span v-if="summary.customBadgeText" class="summary-pill custom">
              {{ summary.customBadgeText }}
            </span>
          </div>

          <div class="aura-trigger-right">
            <span>{{ store.auraConfigOpen ? '收起配置' : '展开配置' }}</span>
          </div>
        </div>
      </template>

      <div class="aura-config-body">
      <div class="config-drawer-head">
        <div class="config-drawer-meta">
          <span class="config-drawer-title">
            {{ report.hasCustomCombatConfig ? '已保留本角色自定义战斗配置' : (report.hasSavedConfig ? '已沿用 PoB 完整配置' : '自动推导战斗配置') }}
            （{{ (report.assumptions || []).length }} 项战斗条件 · {{ toggleableSkills.length }} 个光环/辅助技能）
          </span>
          <el-tag v-if="configuredSpectreCount > 0" size="small" type="success" effect="plain">
            灵体 {{ configuredSpectreCount }} 只
          </el-tag>
          <el-tag v-if="configuredAgItemCount > 0" size="small" type="success" effect="plain">
            幻化守卫 {{ configuredAgItemCount }} 件装
          </el-tag>
          <el-tag v-if="report.mercenaryConfig?.enabled" size="small" :type="report.mercenaryConfig.role === 'carry' ? 'primary' : 'success'" effect="plain">
            {{ report.mercenaryConfig.role === 'carry' ? '佣兵主 C' : '辅助佣兵' }} · {{ report.mercenaryConfig.name || '已启用' }}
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

      <!-- 联合输出（FullDPS）多技能合并开关（仅当可参与输出的主动技能组 >= 2 时展示） -->
      <div v-if="fullDpsEligibleSkills.length >= 2" class="config-sub-panel">
        <div class="sub-panel-title with-help full-dps-head">
          <span>联合输出（FullDPS）</span>
          <el-tag
            size="small"
            :type="selectedFullDpsIndices.length >= 2 ? 'primary' : 'info'"
            effect="plain"
          >
            {{ selectedFullDpsIndices.length >= 2 ? `已合并 ${selectedFullDpsIndices.length} 技能` : '单技能基准' }}
          </el-tag>
          <el-tooltip
            content="勾选 2 个及以上主力输出技能后，输出面板与所有宝石/天赋/换装/参考对比推荐将按 PoB 联合总 DPS（FullDPS）同步评估。"
            placement="top"
            :show-after="150"
          >
            <el-icon class="panel-help-icon" tabindex="0" aria-label="联合输出说明"><QuestionFilled /></el-icon>
          </el-tooltip>
        </div>
        <div class="assumptions-chips">
          <el-check-tag
            v-for="grp in fullDpsEligibleSkills"
            :key="`fulldps:${grp.index}`"
            :checked="grp.includeInFullDPS"
            :class="{ 'is-disabled': store.recalculating || store.analyzing }"
            @change="checked => onToggleFullDpsGroup(grp, checked)"
          >
            {{ grp.displayNameZh || grp.activeSkillNameZh || grp.labelZh || grp.displayName || grp.label }}<span v-if="grp.slotZh" class="full-dps-slot"> · {{ grp.slotZh }}</span>
          </el-check-tag>
        </div>
      </div>

      <!-- 光环 / 魔力保留 / 奉献 / 瓦尔技能开关 -->
      <div v-if="toggleableSkills.length" class="config-sub-panel">
        <div class="sub-panel-title">光环、保留、奉献与瓦尔技能开关（关闭未常驻光环、切换奉献或“仅用瓦尔”即可实时重算）</div>
        <div class="aura-grid">
          <div v-for="sk in toggleableSkills" :key="sk.key" class="aura-item">
            <div class="aura-meta">
              <strong>{{ sk.nameZh || sk.name }}</strong>
              <span class="aura-slot">{{ sk.slotZh || '未装备' }} · {{ sk.level }}/{{ sk.quality }}</span>
              <el-tag v-if="sk.isVaal" size="small" type="warning" effect="plain">瓦尔</el-tag>
              <el-tag v-else-if="sk.isOffering" size="small" type="success" effect="plain">奉献</el-tag>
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

      <!-- 佣兵（Mercenary）配置 -->
      <div class="config-sub-panel mercenary-panel">
        <div class="minion-panel-head">
          <div class="sub-panel-title no-mb with-help">
            <span>佣兵（Mercenary）配置</span>
            <el-tooltip
              content="支持 3.30 光明使者等「佣兵主力输出（Mercenary Carry）」及常规「辅助增益佣兵」：可一键选用预设、粘贴游戏内 Ctrl+C 佣兵凭证文本，或直接导入佣兵 PoB 构筑码 / pobb.in 链接，所有光环、烈焰/破坏连接、照亮范围与换装试算将实时联动 PoB 计算。"
              placement="top"
              :show-after="150"
            >
              <el-icon class="panel-help-icon" tabindex="0" aria-label="佣兵配置说明"><QuestionFilled /></el-icon>
            </el-tooltip>
            <el-switch
              v-model="store.mercenaryDraft.enabled"
              size="small"
              active-text="已启用"
              inactive-text="未启用"
              :disabled="store.recalculating || store.analyzing"
            />
          </div>
          <div class="merc-head-actions">
            <el-button
              v-if="detectedMercUrl"
              size="small"
              plain
              type="primary"
              :loading="mercImporting"
              :disabled="store.recalculating || store.analyzing"
              @click="importDetectedMercenaryUrl"
            >
              载入构筑附带佣兵 PoB
            </el-button>
            <el-button
              size="small"
              plain
              :disabled="store.recalculating || store.analyzing"
              @click="mercImportOpen = !mercImportOpen"
            >
              {{ mercImportOpen ? '收起导入框' : '粘贴凭证 / 佣兵 PoB' }}
            </el-button>
            <el-button
              v-if="store.mercenaryDraft.enabled || report.mercenaryConfig?.enabled"
              size="small"
              link
              type="danger"
              :disabled="store.recalculating || store.analyzing"
              @click="removeMercenary"
            >
              移除佣兵
            </el-button>
            <el-button
              size="small"
              type="primary"
              :disabled="store.recalculating || store.analyzing || !mercenaryDirty"
              @click="applyMercenaryConfig"
            >
              {{ mercenaryDirty ? '应用佣兵配置并重算 PoB' : '当前佣兵配置已生效' }}
            </el-button>
          </div>
        </div>

        <div v-if="mercImportOpen" class="merc-import-box">
          <el-input
            v-model="mercImportText"
            type="textarea"
            :rows="3"
            size="small"
            placeholder="粘贴游戏内 Ctrl+C 佣兵凭证（支持简中/繁中/英文）、PoB 笔记 Merc Skills 文本，或佣兵 PoB 构筑码 / pobb.in 链接"
            :disabled="mercImporting || store.recalculating || store.analyzing"
          />
          <div class="merc-import-actions">
            <span v-if="mercImportError" class="merc-import-err">{{ mercImportError }}</span>
            <span v-else-if="mercImportHint" class="merc-import-ok">{{ mercImportHint }}</span>
            <span v-else class="merc-import-tip">解析后将自动填充佣兵原型、技能、光环、诅咒与装备，点击右侧应用即可重算。</span>
            <el-button
              size="small"
              type="primary"
              :loading="mercImporting"
              :disabled="!mercImportText.trim() || store.recalculating || store.analyzing"
              @click="parseAndFillMercenary"
            >
              解析并填充
            </el-button>
          </div>
        </div>

        <div class="merc-top-controls">
          <div class="merc-ctrl-group">
            <span class="minion-label">定位</span>
            <el-radio-group
              v-model="store.mercenaryDraft.role"
              size="small"
              :disabled="store.recalculating || store.analyzing"
              @change="onMercenaryRoleChange"
            >
              <el-radio-button value="carry">主力输出（佣兵主 C）</el-radio-button>
              <el-radio-button value="support">辅助增益</el-radio-button>
            </el-radio-group>
          </div>
          <div class="merc-ctrl-group merc-preset-wrap">
            <span class="minion-label">快速预设</span>
            <el-select
              :model-value="store.mercenaryDraft.presetId"
              size="small"
              clearable
              filterable
              class="merc-preset-select"
              placeholder="一键选用 3.30 热门佣兵模板…"
              :disabled="store.recalculating || store.analyzing"
              @change="onSelectMercenaryPreset"
            >
              <el-option-group label="主力输出（佣兵主 C）">
                <el-option
                  v-for="preset in carryMercPresets"
                  :key="preset.id"
                  :label="preset.label"
                  :value="preset.id"
                />
              </el-option-group>
              <el-option-group label="辅助增益佣兵">
                <el-option
                  v-for="preset in supportMercPresets"
                  :key="preset.id"
                  :label="preset.label"
                  :value="preset.id"
                />
              </el-option-group>
            </el-select>
          </div>
        </div>

        <div v-if="store.mercenaryDraft.enabled" class="merc-detail-grid">
          <div class="ag-slot-item">
            <span class="ag-slot-label">佣兵原型 / 主技能</span>
            <el-select
              v-model="store.mercenaryDraft.archetypeId"
              size="small"
              class="ag-slot-select"
              :disabled="store.recalculating || store.analyzing"
              @change="onMercenaryArchetypeChange"
            >
              <el-option
                v-for="arch in MERCENARY_ARCHETYPES"
                :key="arch.id"
                :label="`${arch.nameZh} · ${arch.primarySkillZh}`"
                :value="arch.id"
              />
            </el-select>
          </div>

          <div class="ag-slot-item merc-inline-nums">
            <div class="merc-num-field">
              <span class="ag-slot-label">佣兵等级</span>
              <el-input-number
                v-model="store.mercenaryDraft.level"
                size="small"
                :min="1"
                :max="100"
                controls-position="right"
                class="merc-num-input"
                :disabled="store.recalculating || store.analyzing"
              />
            </div>
            <div class="merc-num-field">
              <span class="ag-slot-label">穿戴传奇件数</span>
              <el-input-number
                v-model="store.mercenaryDraft.uniqueItemCount"
                size="small"
                :min="0"
                :max="10"
                controls-position="right"
                class="merc-num-input"
                :disabled="store.recalculating || store.analyzing"
              />
            </div>
          </div>

          <div class="ag-slot-item">
            <span class="ag-slot-label">佣兵自带光环</span>
            <el-select
              v-model="store.mercenaryDraft.auras"
              multiple
              filterable
              clearable
              collapse-tags-tooltip
              size="small"
              class="ag-slot-select"
              placeholder="选择佣兵开启的光环"
              :disabled="store.recalculating || store.analyzing"
            >
              <el-option
                v-for="aura in MERCENARY_AURA_OPTIONS"
                :key="aura.id"
                :label="aura.nameZh"
                :value="aura.nameEn"
              >
                <div class="opt-row">
                  <span>{{ aura.nameZh }}</span>
                  <span class="opt-desc">{{ aura.summary }}</span>
                </div>
              </el-option>
            </el-select>
          </div>

          <div class="ag-slot-item">
            <span class="ag-slot-label">佣兵施加诅咒 / 印记</span>
            <el-select
              v-model="store.mercenaryDraft.curses"
              multiple
              filterable
              clearable
              collapse-tags-tooltip
              size="small"
              class="ag-slot-select"
              placeholder="选择佣兵施加的诅咒或印记"
              :disabled="store.recalculating || store.analyzing"
            >
              <el-option
                v-for="curse in MERCENARY_CURSE_OPTIONS"
                :key="curse.id"
                :label="curse.nameZh"
                :value="curse.nameEn"
              >
                <div class="opt-row">
                  <span>{{ curse.nameZh }}</span>
                  <span class="opt-desc">{{ curse.summary }}</span>
                </div>
              </el-option>
            </el-select>
          </div>

          <div class="ag-slot-item merc-gear-span">
            <span class="ag-slot-label">佣兵核心暗金装备</span>
            <el-select
              v-model="store.mercenaryDraft.gearIds"
              multiple
              filterable
              clearable
              collapse-tags-tooltip
              size="small"
              class="ag-slot-select"
              placeholder="选择佣兵穿戴的关键暗金（如魔暴之痕、仇恨之拥、珀奎尔之趾、王者之刃、多里亚尼原型…）"
              :disabled="store.recalculating || store.analyzing"
            >
              <el-option
                v-for="gear in MERCENARY_GEAR_OPTIONS"
                :key="gear.id"
                :label="gear.nameZh"
                :value="gear.id"
              >
                <div class="opt-row">
                  <span>{{ gear.nameZh }}</span>
                  <span class="opt-desc">{{ gear.summary }}</span>
                </div>
              </el-option>
            </el-select>
          </div>
        </div>

        <div v-if="store.mercenaryDraft.enabled && store.mercenaryDraft.sourceLabel" class="merc-source-foot">
          <span>当前数据来源：{{ store.mercenaryDraft.sourceLabel }}</span>
          <span v-if="store.mercenaryDraft.primarySkill"> · 主技能：{{ store.mercenaryDraft.primarySkill }}</span>
          <span v-if="store.mercenaryDraft.embeddedItemRaws?.length"> · 已内嵌 {{ store.mercenaryDraft.embeddedItemRaws.length }} 件装备</span>
          <span v-else-if="store.mercenaryDraft.customXml"> · 已载入完整佣兵 PoB</span>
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
        <div class="sub-panel-title with-help">
          <span>战斗条件假设（点击即可切换或调整数值并重算）</span>
          <el-tooltip
            content="仅对构筑具备真实来源的机制（如盛怒、三体共鸣、护体、灵巧、顺风、偷取、狂噬等）展示并自动推导默认值；默认按终局 Boss 口径计算，与 poe.ninja 刷图面板存在正常差异。"
            placement="top"
            :show-after="150"
          >
            <el-icon class="panel-help-icon" tabindex="0" aria-label="战斗配置口径说明"><QuestionFilled /></el-icon>
          </el-tooltip>
        </div>
        <div class="assumptions-chips">
          <template v-for="item in report.assumptions || []" :key="item.key">
            <div v-if="item.type === 'number'" class="numeric-assumption-item">
              <el-check-tag
                :checked="Boolean(item.value)"
                :title="item.reason"
                @change="() => onToggleAssumption(item)"
              >
                {{ item.value ? (item.shortLabel || item.label) : item.label }}
              </el-check-tag>
              <el-input-number
                v-if="item.value"
                :model-value="Number(item.numericValue ?? item.numericOn ?? 0)"
                size="small"
                class="assumption-num-input"
                :min="item.min ?? 0"
                :max="item.max ?? 100"
                :step="item.key === 'configResonanceCount' ? 5 : (item.key === 'multiplierRage' ? 5 : 1)"
                controls-position="right"
                :disabled="store.recalculating || store.analyzing"
                @change="val => onChangeNumericAssumption(item, val)"
              />
            </div>
            <el-check-tag
              v-else
              :checked="item.type === 'select' ? item.value === 'Pinnacle' : Boolean(item.value)"
              :title="item.reason"
              @change="() => onToggleAssumption(item)"
            >
              {{ item.label }}
            </el-check-tag>
          </template>
        </div>
      </div>
      </div>
    </el-collapse-item>
  </el-collapse>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { Operation, QuestionFilled } from '@element-plus/icons-vue'
import {
  ANIMATE_GUARDIAN_GLOVE_VAAL_CURSES,
  ANIMATE_GUARDIAN_PRESETS,
  ANIMATE_GUARDIAN_SLOTS,
  MERCENARY_ARCHETYPES,
  MERCENARY_AURA_OPTIONS,
  MERCENARY_CURSE_OPTIONS,
  MERCENARY_GEAR_OPTIONS,
  MERCENARY_PRESETS,
  SPECTRE_CATALOG,
  buildAuraCombatSummary,
  createEmptyMercenaryConfig,
  getMercenaryArchetype,
  getMercenaryPresetById
} from '../../../shared/pobAdvisor.js'
import { usePobAdvisorStore } from './advisorStore.js'

const store = usePobAdvisorStore()
const panelRef = ref(null)
const activePanelNames = computed({
  get: () => (store.auraConfigOpen ? ['aura-config'] : []),
  set: (names) => {
    store.auraConfigOpen = Array.isArray(names) ? names.includes('aura-config') : names === 'aura-config'
  }
})

const report = computed(() => store.report)
const metrics = computed(() => report.value?.snapshot?.metrics || {})
const manaReservations = computed(() => report.value?.snapshot?.manaReservations || [])
const toggleableSkills = computed(() => report.value?.toggleableSkills || [])
const fullDpsEligibleSkills = computed(() =>
  (report.value?.snapshot?.skills || []).filter(g => g?.enabled && g.canIncludeInFullDPS)
)
const selectedFullDpsIndices = computed(() =>
  fullDpsEligibleSkills.value.filter(g => g.includeInFullDPS).map(g => g.index)
)
const summary = computed(() => buildAuraCombatSummary(report.value))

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

const minionDirty = computed(() => store.isMinionDraftDirty)
const mercenaryDirty = computed(() => store.isMercenaryDraftDirty)
const carryMercPresets = MERCENARY_PRESETS.filter(p => p.role === 'carry')
const supportMercPresets = MERCENARY_PRESETS.filter(p => p.role === 'support')

const mercImportOpen = ref(false)
const mercImportText = ref('')
const mercImporting = ref(false)
const mercImportError = ref('')
const mercImportHint = ref('')

const detectedMercUrl = computed(() => {
  const url = String(report.value?.detectedMercenarySource?.mercBuildUrl || '').trim()
  if (!url) return ''
  if (store.mercenaryDraft?.enabled && store.mercenaryDraft?.customXml) return ''
  return url
})

watch(() => report.value?.sessionId, () => {
  if ((report.value?.snapshot?.metrics?.manaUnreserved ?? 0) < 0 && toggleableSkills.value.length) {
    store.auraConfigOpen = true
  } else if (summary.value.needsMercenaryAttention) {
    store.auraConfigOpen = true
  }
})

function onMercenaryRoleChange(role) {
  if (!store.mercenaryDraft.enabled) {
    store.mercenaryDraft.enabled = true
  }
  if (role === 'support' && store.mercenaryDraft.archetypeId === 'kineticist' && !store.mercenaryDraft.auras?.length) {
    store.mercenaryDraft.archetypeId = 'support_merc'
  }
}

function onSelectMercenaryPreset(presetId) {
  if (!presetId) return
  const preset = getMercenaryPresetById(presetId)
  if (!preset) return
  store.mercenaryDraft = {
    ...createEmptyMercenaryConfig(),
    enabled: true,
    role: preset.role,
    source: 'preset',
    presetId: preset.id,
    archetypeId: preset.archetypeId,
    name: preset.name,
    buildTitle: preset.label,
    level: preset.level || 83,
    primarySkill: preset.primarySkill,
    supportGems: [...(preset.supportGems || [])],
    auras: [...(preset.auras || [])],
    curses: [...(preset.curses || [])],
    gearIds: [...(preset.gearIds || [])],
    uniqueItemCount: preset.uniqueItemCount ?? (preset.gearIds?.length || 3),
    sourceLabel: `预设：${preset.name}`
  }
  mercImportError.value = ''
  mercImportHint.value = ''
}

function onMercenaryArchetypeChange(archId) {
  const arch = getMercenaryArchetype(archId)
  if (!arch) return
  store.mercenaryDraft.primarySkill = arch.primarySkillEn
  if (!store.mercenaryDraft.name || MERCENARY_ARCHETYPES.some(a => a.nameZh === store.mercenaryDraft.name)) {
    store.mercenaryDraft.name = arch.nameZh
  }
  if (!store.mercenaryDraft.supportGems?.length) {
    store.mercenaryDraft.supportGems = [...arch.defaultSupports]
  }
}

async function parseAndFillMercenary() {
  const raw = mercImportText.value.trim()
  if (!raw || mercImporting.value) return
  mercImporting.value = true
  mercImportError.value = ''
  mercImportHint.value = ''
  try {
    const res = await store.parseMercenaryInput(raw, store.mercenaryDraft?.role || null)
    if (!res?.success || !res?.data?.mercenaryConfig) {
      mercImportError.value = res?.error?.message || '未能解析该佣兵文本或 PoB 链接'
      return
    }
    store.mercenaryDraft = {
      ...createEmptyMercenaryConfig(),
      ...res.data.mercenaryConfig,
      enabled: true
    }
    mercImportHint.value = `已识别：${store.mercenaryDraft.name}（主技能 ${store.mercenaryDraft.primarySkill}）`
    mercImportOpen.value = false
  } catch (err) {
    mercImportError.value = err?.message || '佣兵数据解析失败'
  } finally {
    mercImporting.value = false
  }
}

async function importDetectedMercenaryUrl() {
  const url = detectedMercUrl.value
  if (!url || mercImporting.value) return
  mercImportText.value = url
  await parseAndFillMercenary()
  if (!mercImportError.value && store.mercenaryDraft.enabled) {
    applyMercenaryConfig()
  }
}

function applyMercenaryConfig() {
  if (store.recalculating || store.analyzing) return
  store.recalculate({
    mercenaryConfig: store.buildCleanMercenaryDraft()
  })
}

function removeMercenary() {
  if (store.recalculating || store.analyzing) return
  store.mercenaryDraft = createEmptyMercenaryConfig()
  mercImportError.value = ''
  mercImportHint.value = ''
  store.recalculate({
    mercenaryConfig: createEmptyMercenaryConfig()
  })
}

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

function onToggleFullDpsGroup(group, checked) {
  if (store.recalculating || store.analyzing) return
  const nextSet = new Set(
    (report.value?.snapshot?.skills || [])
      .filter(g => g?.enabled && g.includeInFullDPS)
      .map(g => g.index)
  )
  if (checked) nextSet.add(group.index)
  else nextSet.delete(group.index)
  store.recalculate({
    fullDpsGroupIndices: [...nextSet].sort((a, b) => a - b)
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
  if (item.type === 'number' || item.key === 'multiplierWitheredStackCount') {
    store.recalculate({
      configOverrides: { [item.key]: item.value ? 0 : (item.numericOn || 10) }
    })
    return
  }
  store.recalculate({
    configOverrides: { [item.key]: !item.value }
  })
}

function onChangeNumericAssumption(item, value) {
  if (store.recalculating || store.analyzing) return
  const num = Number(value)
  if (!Number.isFinite(num)) return
  const clamped = Math.max(item.min ?? 0, Math.min(item.max ?? 100, Math.floor(num)))
  if (clamped === Number(item.numericValue)) return
  store.recalculate({
    configOverrides: { [item.key]: clamped }
  })
}
</script>

<style scoped lang="less">
.aura-config-card {
  border-radius: 10px;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
  overflow: hidden;
  transition: border-color 0.15s ease;
  &.open {
    border-color: color-mix(in srgb, var(--brand-color) 42%, var(--border-base));
  }
  :deep(.el-collapse-item__header) {
    height: auto;
    min-height: 54px;
    padding: 0 14px 0 0;
    border-bottom: 0;
    background: transparent;
    color: inherit;
    line-height: normal;
  }
  :deep(.el-collapse-item__wrap) {
    border-bottom: 0;
    background: transparent;
  }
  :deep(.el-collapse-item__content) {
    padding: 0;
  }
}

.aura-config-trigger {
  width: 100%;
  flex: 1;
  min-width: 0;
  padding: 12px 10px 12px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  text-align: left;
}

.aura-trigger-left {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.config-icon-box {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--surface-2, var(--bg-secondary));
  border: 1px solid var(--border-base);
  color: var(--brand-color);
  flex-shrink: 0;
}

.linear-svg {
  width: 16px;
  height: 16px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.65;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.aura-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
  white-space: nowrap;
}

.attention-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warning-color);
  flex-shrink: 0;
}

.aura-summary-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  flex: 1;
  min-width: 0;
}

.aura-fallback-text {
  font-size: 12px;
  color: var(--text-secondary);
}

.summary-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.45;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-regular);
  white-space: nowrap;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  &.aura {
    border-color: color-mix(in srgb, var(--brand-color) 36%, transparent);
    background: color-mix(in srgb, var(--brand-color) 11%, var(--surface-2, var(--bg-secondary)));
    color: var(--text-primary);
  }
  &.ok {
    border-color: color-mix(in srgb, var(--success-color) 34%, transparent);
    background: color-mix(in srgb, var(--success-color) 11%, transparent);
    color: var(--success-color);
  }
  &.info {
    border-color: color-mix(in srgb, var(--info-color, #709CC6) 36%, transparent);
    background: color-mix(in srgb, var(--info-color, #709CC6) 11%, transparent);
    color: var(--info-color, #709CC6);
  }
  &.warn,
  &.custom {
    border-color: color-mix(in srgb, var(--warning-color) 38%, transparent);
    background: color-mix(in srgb, var(--warning-color) 12%, transparent);
    color: var(--warning-color);
  }
  &.danger {
    border-color: color-mix(in srgb, var(--danger-color) 42%, transparent);
    background: color-mix(in srgb, var(--danger-color) 13%, transparent);
    color: var(--danger-color);
    font-weight: 600;
  }
}

.aura-trigger-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--brand-color);
  white-space: nowrap;
}

.aura-chevron {
  font-size: 14px;
  color: var(--text-secondary);
  transition: transform 0.18s ease, color 0.18s ease;
}
.aura-config-card.open .aura-chevron {
  transform: rotate(180deg);
  color: var(--brand-color);
}

.aura-config-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 18px 16px;
  border-top: 1px solid var(--border-lighter, var(--border-base));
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
.sub-panel-title.with-help {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.full-dps-head {
  gap: 8px;
}
.full-dps-slot {
  font-size: 11px;
  opacity: 0.72;
}
.panel-help-icon {
  font-size: 13px;
  color: var(--text-secondary);
  cursor: help;
  opacity: 0.8;
  &:hover,
  &:focus-visible {
    opacity: 1;
    color: var(--brand-color);
    outline: none;
  }
}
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
.numeric-assumption-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.assumption-num-input {
  width: 82px;
}

.mercenary-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.merc-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.merc-import-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--surface-1, var(--bg-primary));
}
.merc-import-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.merc-import-tip {
  font-size: 12px;
  color: var(--text-secondary);
}
.merc-import-err {
  font-size: 12px;
  color: var(--danger-color, #ef4444);
}
.merc-import-ok {
  font-size: 12px;
  color: var(--success-color, #22c55e);
}
.merc-top-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.merc-ctrl-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.merc-preset-wrap {
  flex: 1;
  min-width: 240px;
}
.merc-preset-select {
  flex: 1;
  min-width: 220px;
}
.merc-detail-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 10px;
}
.merc-inline-nums {
  display: flex;
  flex-direction: row !important;
  align-items: flex-end;
  gap: 12px;
}
.merc-num-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
}
.merc-num-input {
  width: 100%;
}
.merc-gear-span {
  grid-column: 1 / -1;
}
.merc-source-foot {
  font-size: 12px;
  color: var(--text-secondary);
}

@media (max-width: 1040px) {
  .aura-config-trigger {
    flex-wrap: wrap;
    row-gap: 10px;
    padding: 12px 16px;
  }
  .aura-trigger-left {
    order: 1;
  }
  .aura-trigger-right {
    order: 2;
    margin-left: auto;
  }
  .aura-summary-strip {
    order: 3;
    flex-basis: 100%;
    padding-left: 40px;
  }
  .aura-grid {
    grid-template-columns: 1fr;
  }
}
</style>
