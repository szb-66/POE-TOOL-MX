<template>
  <div class="craft-optimizer-panel">
    <el-row :gutter="16" class="optimizer-grid app-grid">
      <!-- Left Column: Target Setup & Affix Tuning -->
      <el-col :xs="24" :lg="9" :xl="9" class="target-column">
        <el-card class="target-setup-card" shadow="never">
          <template #header>
            <div class="setup-header">
              <div class="setup-title-group">
                <b>目标成品设定与词缀微调</b>
                <div v-if="contextLabel || versionUnconfirmed || showDataUpdate" class="setup-context-row">
                  <el-tooltip
                    v-if="contextLabel"
                    placement="bottom-start"
                    :content="snapshotDetails || contextLabel"
                    :disabled="!snapshotDetails"
                  >
                    <span class="setup-context-meta" tabindex="0" data-testid="optimizer-context-meta">
                      {{ contextLabel }}
                    </span>
                  </el-tooltip>
                  <el-tag v-if="versionUnconfirmed" type="warning" size="small">版本未确认</el-tag>
                  <template v-if="showDataUpdate">
                    <el-button
                      size="small"
                      link
                      type="primary"
                      :loading="updatingData"
                      class="context-update-btn"
                      @click="emit('update-data')"
                    >
                      更新 POEDB 数据
                    </el-button>
                    <el-button
                      v-if="updatingData"
                      size="small"
                      link
                      class="context-update-btn"
                      @click="emit('cancel-update')"
                    >
                      取消
                    </el-button>
                  </template>
                </div>
              </div>
              <div class="setup-actions">
                <el-button size="small" type="primary" @click="openPasteDialog">
                  粘贴成品装备 (Ctrl+C)
                </el-button>
                <el-button size="small" plain @click="handleResetDraft">
                  手动新建
                </el-button>
                <el-button size="small" plain @click="priceDrawerVisible = true">
                  行情与覆盖
                  <span
                    v-if="optimizerStore.overrideCount > 0"
                    class="override-dot"
                    :title="optimizerStore.overrideAnomalyCount > 0 ? `有 ${optimizerStore.overrideAnomalyCount} 项覆盖价偏离实时行情超过 5 倍` : ''"
                  >
                    {{ optimizerStore.overrideCount }}{{ optimizerStore.overrideAnomalyCount > 0 ? '!' : '' }}
                  </span>
                </el-button>
              </div>
            </div>
          </template>

          <div class="setup-body">
            <!-- Saved Target Presets Bar -->
            <div class="preset-strip" data-testid="optimizer-preset-strip">
              <PresetBar
                class="optimizer-preset-bar"
                size="small"
                compact
                :model-value="optimizerStore.activePresetId"
                :presets="optimizerStore.presets"
                :placeholder="optimizerStore.presets.length ? '选择已保存预设' : '暂无预设，点击 + 保存当前设定'"
                create-title="保存当前设定为新预设"
                rename-title="重命名当前预设"
                delete-title="删除当前预设"
                :can-rename="Boolean(optimizerStore.activePreset)"
                :can-delete="Boolean(optimizerStore.activePreset)"
                @change="handleApplyPreset"
                @create="handleCreatePreset"
                @rename="handleRenamePreset"
                @delete="handleDeletePreset"
              >
                <template #prefix>
                  <span class="preset-strip-label">预设</span>
                </template>
                <template #extra>
                  <el-button
                    v-if="optimizerStore.activePreset"
                    size="small"
                    plain
                    class="preset-overwrite-btn"
                    title="用当前目标设定覆盖更新此预设"
                    data-testid="preset-overwrite-btn"
                    @click="handleOverwritePreset"
                  >
                    更新
                  </el-button>
                </template>
              </PresetBar>
            </div>

            <!-- Unmapped lines diagnostic notice -->
            <el-alert
              v-if="draft.unmappedLines?.length"
              type="warning"
              show-icon
              :closable="false"
            >
              <template #title>
                有 {{ draft.unmappedLines.length }} 条特殊词缀未纳入自动做装词缀池（{{ draft.unmappedLines.slice(0, 2).join('；') }}）
              </template>
            </el-alert>

            <!-- Step 1: Base & Item Level -->
            <div class="form-section">
              <div class="base-ilvl-row">
                <div class="field-item field-grow">
                  <label>装备底材</label>
                  <el-select
                    :model-value="draft.baseId"
                    filterable
                    remote
                    size="small"
                    placeholder="搜索并选择底材（如 亵渎法杖、暮光法衣、脊弓）"
                    :remote-method="handleSearchBase"
                    @change="handleSelectBase"
                  >
                    <el-option
                      v-for="base in optimizerStore.bases"
                      :key="base.id"
                      :label="base.displayName || base.name"
                      :value="base.id"
                    >
                      <span>{{ base.displayName || base.name }}</span>
                      <small class="base-opt-sub">{{ itemClassLabel(base.itemClass) }}</small>
                    </el-option>
                  </el-select>
                </div>

                <div class="field-item field-ilvl">
                  <label>物品等级</label>
                  <el-input-number
                    :model-value="draft.itemLevel"
                    :min="1"
                    :max="100"
                    size="small"
                    controls-position="right"
                    @change="optimizerStore.setItemLevel($event)"
                  />
                </div>
              </div>

              <div v-if="draft.baseId" class="base-meta-pills">
                <span class="meta-pill">{{ draft.displayBaseName || draft.baseName }}</span>
                <span v-if="draft.itemClass" class="meta-pill">{{ itemClassLabel(draft.itemClass) }}</span>
                <span class="meta-pill">iLvl {{ draft.itemLevel }}</span>
                <span v-if="draft.variant?.influences?.length" class="meta-pill is-influence">
                  势力：{{ formatInfluences(draft.variant.influences) }}
                </span>
                <span v-else-if="draft.variant?.kind === 'synthesized'" class="meta-pill is-influence">
                  追忆基底
                </span>
              </div>
            </div>

            <!-- Step 2: Variant Strategy & Optional Inline Base Costs -->
            <div class="form-section variant-section">
              <div class="section-label-row">
                <label>起手变体策略</label>
                <el-button size="small" text type="primary" @click="showInlineBaseCosts = !showInlineBaseCosts">
                  {{ showInlineBaseCosts ? '收起底材单价' : '设置底材单价（可选）' }}
                </el-button>
              </div>

              <el-radio-group
                :model-value="draft.variantMode"
                size="small"
                class="variant-mode-group"
                @change="optimizerStore.setVariantMode($event)"
              >
                <el-radio-button value="auto" :disabled="isSpecialLockedOnly">
                  自动寻优最佳破裂/起手变体（推荐）
                </el-radio-button>
                <el-radio-button value="locked">
                  锁定当前起手变体
                </el-radio-button>
              </el-radio-group>

              <!-- Locked Variant Detail Selector -->
              <div v-if="draft.variantMode === 'locked'" class="locked-variant-box">
                <div class="locked-kind-row">
                  <small>锁定基底类型：</small>
                  <el-radio-group
                    :model-value="draft.variant?.kind || 'normal'"
                    size="small"
                    @change="handleLockedKindChange"
                  >
                    <el-radio-button value="normal">普通白底</el-radio-button>
                    <el-radio-button value="fractured">指定破裂底</el-radio-button>
                    <el-radio-button value="influenced">势力底</el-radio-button>
                    <el-radio-button value="synthesized">追忆底</el-radio-button>
                  </el-radio-group>
                </div>

                <div v-if="draft.variant?.kind === 'influenced'" class="locked-sub-control">
                  <el-select
                    :model-value="draft.variant.influences"
                    multiple
                    :multiple-limit="2"
                    size="small"
                    placeholder="选择 1 或 2 种势力（如 塑界者 + 圣战者）"
                    @change="optimizerStore.setVariantConfig({ kind: 'influenced', influences: $event })"
                  >
                    <el-option
                      v-for="opt in INFLUENCE_OPTIONS"
                      :key="opt.value"
                      :label="opt.label"
                      :value="opt.value"
                    />
                  </el-select>
                </div>

                <div v-if="draft.variant?.kind === 'fractured'" class="locked-sub-control">
                  <el-select
                    :model-value="draft.variant.fracturedTierId"
                    size="small"
                    clearable
                    placeholder="从下方目标词缀中指定已锁定的破裂词缀"
                    @change="optimizerStore.setVariantConfig({ kind: 'fractured', fracturedTierId: $event })"
                  >
                    <el-option
                      v-for="target in optimizerStore.activeExplicitTargets"
                      :key="target.id"
                      :label="`[${target.affixType === 'suffix' ? '后' : '前'}] ${target.text}`"
                      :value="target.minTierId"
                    />
                  </el-select>
                </div>
              </div>

              <!-- Optional Inline Base Cost Inputs -->
              <div v-if="showInlineBaseCosts" class="inline-base-costs">
                <div class="inline-cost-field">
                  <label>白底单价</label>
                  <div class="cost-control">
                    <el-input-number
                      :model-value="optimizerStore.baseCostInputs.clean.amount"
                      :min="0"
                      :precision="2"
                      :controls="false"
                      size="small"
                      placeholder="默认 0"
                      @update:model-value="optimizerStore.setBaseCostInput('clean', { amount: $event })"
                    />
                    <el-button
                      size="small"
                      class="unit-toggle-btn"
                      @click="toggleBaseCostUnit('clean')"
                    >
                      {{ optimizerStore.baseCostInputs.clean.unit }}
                    </el-button>
                  </div>
                </div>

                <div class="inline-cost-field">
                  <label>现成破裂底单价</label>
                  <div class="cost-control">
                    <el-input-number
                      :model-value="optimizerStore.baseCostInputs.fractured.amount"
                      :min="0"
                      :precision="2"
                      :controls="false"
                      size="small"
                      placeholder="留空自动对比"
                      @update:model-value="optimizerStore.setBaseCostInput('fractured', { amount: $event })"
                    />
                    <el-button
                      size="small"
                      class="unit-toggle-btn"
                      @click="toggleBaseCostUnit('fractured')"
                    >
                      {{ optimizerStore.baseCostInputs.fractured.unit }}
                    </el-button>
                  </div>
                </div>

                <div class="inline-cost-field">
                  <label>势力底单价</label>
                  <div class="cost-control">
                    <el-input-number
                      :model-value="optimizerStore.baseCostInputs.influenced.amount"
                      :min="0"
                      :precision="2"
                      :controls="false"
                      size="small"
                      placeholder="留空自动对比"
                      @update:model-value="optimizerStore.setBaseCostInput('influenced', { amount: $event })"
                    />
                    <el-button
                      size="small"
                      class="unit-toggle-btn"
                      @click="toggleBaseCostUnit('influenced')"
                    >
                      {{ optimizerStore.baseCostInputs.influenced.unit }}
                    </el-button>
                  </div>
                </div>

                <div class="inline-cost-field">
                  <label>每万奇术之尘折算 (C)</label>
                  <div class="cost-control">
                    <el-input-number
                      :model-value="optimizerStore.baseCostInputs.dustPer10k.amount"
                      :min="0"
                      :precision="2"
                      :controls="false"
                      size="small"
                      placeholder="默认 0 不计入"
                      @update:model-value="optimizerStore.setBaseCostInput('dustPer10k', { amount: $event ?? 0 })"
                    />
                    <span class="unit-static-label">C</span>
                  </div>
                </div>

                <div class="inline-cost-field">
                  <label>每万金币折算 (C)</label>
                  <div class="cost-control">
                    <el-input-number
                      :model-value="optimizerStore.baseCostInputs.goldPer10k.amount"
                      :min="0"
                      :precision="2"
                      :controls="false"
                      size="small"
                      placeholder="默认 0 不计入"
                      @update:model-value="optimizerStore.setBaseCostInput('goldPer10k', { amount: $event ?? 0 })"
                    />
                    <span class="unit-static-label">C</span>
                  </div>
                </div>
              </div>
            </div>

            <!-- Step 3: Target Affixes List (Prefix / Suffix / Eldritch Implicit) -->
            <div class="form-section affixes-section">
              <div class="section-label-row">
                <label>{{ optimizerStore.valueMode ? '目标词缀（性价比模式 · 任意 T 级）' : '目标词缀与最低可接受 T 级' }}</label>
                <div class="value-mode-toggle" data-testid="value-mode-toggle">
                  <el-switch
                    v-model="valueModeModel"
                    size="small"
                    aria-label="性价比模式"
                    data-testid="value-mode-switch"
                  />
                  <span class="value-mode-label">性价比模式</span>
                  <el-tooltip
                    content="开启后忽略各目标词最低 T 级（任意 T 级即达标），自动对比各档低物品等级底材过滤高 T 杂词的收益与市集实价择优推荐，市集查价同步不限 T 级下限"
                    placement="top"
                    :show-after="120"
                  >
                    <span class="pool-approx-tip" tabindex="0" aria-label="性价比模式说明">?</span>
                  </el-tooltip>
                </div>
              </div>

              <el-alert
                v-if="optimizerStore.targetValidationWarning"
                :title="optimizerStore.targetValidationWarning"
                type="warning"
                show-icon
                :closable="false"
              />

              <!-- Prefixes & Suffixes Cohesive Match-Pool Modules -->
              <div
                v-for="sideCfg in AFFIX_SIDE_MODULES"
                :key="sideCfg.side"
                class="affix-group-box"
                :data-affix-module="sideCfg.side"
              >
                <div class="affix-group-head">
                  <span class="group-tag" :class="sideCfg.tagClass">{{ sideCfg.title }}</span>

                  <!-- Single-pool mode: inline stepper directly in header (no nested box) -->
                  <div v-if="getSidePools(sideCfg.side).length === 1" class="pool-head-controls">
                    <div
                      class="pool-stepper"
                      :class="{ 'is-over': getSideRequiredSlots(sideCfg.side) > getSideMaxCap(sideCfg.side) }"
                      :data-testid="`${sideCfg.side}-pool-stepper`"
                    >
                      <span class="stepper-prefix">达标</span>
                      <button
                        type="button"
                        class="stepper-btn"
                        :data-testid="`${sideCfg.side}-stepper-dec`"
                        :disabled="getSidePools(sideCfg.side)[0].targetCount <= getSidePools(sideCfg.side)[0].pinnedCount"
                        title="减少需达标条数"
                        @click="handleStepPoolCount(getSidePools(sideCfg.side)[0], -1)"
                      >−</button>
                      <span class="stepper-val">{{ getSidePools(sideCfg.side)[0].targetCount }}</span>
                      <button
                        type="button"
                        class="stepper-btn"
                        :data-testid="`${sideCfg.side}-stepper-inc`"
                        :disabled="getSidePools(sideCfg.side)[0].targetCount >= getSidePools(sideCfg.side)[0].maxSelectableCount"
                        title="增加需达标条数"
                        @click="handleStepPoolCount(getSidePools(sideCfg.side)[0], 1)"
                      >+</button>
                      <span class="stepper-total">/ {{ getSidePools(sideCfg.side)[0].enabledCount }}</span>
                    </div>
                    <el-tooltip
                      v-if="getSideActiveCount(sideCfg.side) >= 9"
                      content="单侧启用 9~12 条候选时将自动启用分桶大小偏置近似，并由蒙特卡洛真值校验兜底"
                      placement="top"
                    >
                      <span class="pool-approx-tip" tabindex="0" aria-label="分桶近似说明">?</span>
                    </el-tooltip>
                  </div>

                  <!-- Multi-pool mode: side total slot usage summary -->
                  <div v-else class="pool-head-controls">
                    <small :class="{ 'is-over': getSideRequiredSlots(sideCfg.side) > getSideMaxCap(sideCfg.side) }">
                      共需 {{ getSideRequiredSlots(sideCfg.side) }} / {{ getSideMaxCap(sideCfg.side) }}
                    </small>
                    <el-tooltip
                      v-if="getSideActiveCount(sideCfg.side) >= 9"
                      content="单侧启用 9~12 条候选时将自动启用分桶大小偏置近似，并由蒙特卡洛真值校验兜底"
                      placement="top"
                    >
                      <span class="pool-approx-tip" tabindex="0" aria-label="分桶近似说明">?</span>
                    </el-tooltip>
                  </div>
                </div>

                <!-- Single-pool flat layout (zero redundant nested sub-box) -->
                <template v-if="getSidePools(sideCfg.side).length === 1">
                  <div v-if="getSidePools(sideCfg.side)[0].targets.length" class="affix-rows">
                    <div
                      v-for="target in getSidePools(sideCfg.side)[0].targets"
                      :key="target.id"
                      class="affix-row"
                      :class="{ 'is-disabled': !target.enabled, 'is-pinned': target.enabled && target.pinned }"
                      :data-target-id="target.id"
                    >
                      <el-checkbox
                        :model-value="target.enabled"
                        @change="optimizerStore.toggleExplicitTarget(target.id, $event)"
                      />
                      <button
                        type="button"
                        class="pin-btn"
                        :class="{ 'is-pinned': target.enabled && target.pinned }"
                        :disabled="!target.enabled"
                        :aria-pressed="String(Boolean(target.enabled && target.pinned))"
                        :title="target.pinned ? '已设为必选，点击取消' : '设为必选词条'"
                        :data-testid="`pin-btn-${target.id}`"
                        @click="handleToggleTargetPin(target.id)"
                      >
                        <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true">
                          <path d="M9.828.722a.5.5 0 0 1 .354.146l4.95 4.95a.5.5 0 0 1 0 .707c-.48.48-1.072.588-1.503.588-.177 0-.335-.018-.46-.039l-3.134 3.134a5.927 5.927 0 0 1 .16 1.013c.046.702-.032 1.687-.72 2.375a.5.5 0 0 1-.707 0l-2.829-2.828-3.182 3.182c-.195.195-1.219.902-1.414.707-.195-.195.512-1.22.707-1.414l3.182-3.182-2.828-2.829a.5.5 0 0 1 0-.707c.688-.688 1.673-.767 2.375-.72a5.922 5.922 0 0 1 1.013.16l3.134-3.133a2.772 2.772 0 0 1-.04-.461c0-.43.108-1.022.589-1.503a.5.5 0 0 1 .353-.146z"/>
                        </svg>
                      </button>
                      <div class="affix-main">
                        <div class="affix-text-line">
                          <span class="affix-desc">{{ target.text }}</span>
                        </div>
                        <div class="affix-badges">
                          <span
                            v-for="ch in (target.providerChannels?.length ? target.providerChannels.filter((c) => c !== '工艺') : [sourceLabel({ source: target.source })])"
                            :key="ch"
                            class="src-badge"
                          >{{ ch }}</span>
                          <span
                            v-if="optimizerStore.draft.variantMode === 'locked' && optimizerStore.draft.variant?.kind === 'fractured' && optimizerStore.draft.variant?.fracturedTierId === target.minTierId"
                            class="src-badge is-fractured"
                          >已锁定破裂胚子</span>
                          <span v-if="target.isCraftedOnSource" class="src-badge is-crafted">工艺专属</span>
                          <span v-else-if="target.canBenchCraft" class="src-badge is-benchable">可工艺收尾</span>
                          <span v-if="!target.enabled" class="src-badge is-ignored">已作为凑数剔除</span>
                        </div>
                      </div>

                      <el-tooltip
                        v-if="optimizerStore.valueMode"
                        content="性价比模式下忽略最低 T 级限制（任意 T 级即达标），关闭后恢复原设定"
                        placement="top"
                        :show-after="120"
                      >
                        <span class="tier-any-pill" data-testid="tier-any-pill">任意 T</span>
                      </el-tooltip>
                      <el-select
                        v-else
                        :model-value="target.minTierId"
                        size="small"
                        :disabled="!target.enabled || (target.availableTiers?.length || 0) <= 1"
                        class="tier-select"
                        @change="optimizerStore.setExplicitTargetMinTier(target.id, $event)"
                      >
                        <el-option
                          v-for="tierOpt in target.availableTiers"
                          :key="tierOpt.tierId"
                          :label="formatTargetTierSelectLabel(target, tierOpt)"
                          :value="tierOpt.tierId"
                        >
                          <div class="tier-option-row">
                            <b>{{ formatTargetTierSelectLabel(target, tierOpt) }}</b>
                            <span>{{ tierOpt.text }}</span>
                          </div>
                        </el-option>
                      </el-select>

                      <el-button
                        size="small"
                        text
                        type="danger"
                        class="remove-btn"
                        title="移除此词缀"
                        @click="optimizerStore.removeExplicitTarget(target.id)"
                      >
                        ×
                      </el-button>
                    </div>
                  </div>

                  <!-- Single-pool inline adder + create-pool button -->
                  <div class="affix-inline-adder">
                    <div
                      v-if="isAdderActive(sideCfg.side, getSidePools(sideCfg.side)[0].id)"
                      class="affix-inline-picker"
                    >
                      <el-select
                        :ref="(el) => setAdderSelectRef(sideCfg.side, getSidePools(sideCfg.side)[0].id, el)"
                        v-model="sideAdderSelection"
                        filterable
                        remote
                        size="small"
                        :loading="searchingCatalog"
                        :remote-method="handleSideCatalogSearch"
                        :placeholder="sideCfg.placeholder"
                        class="affix-picker-select"
                        :data-testid="`${sideCfg.side}-affix-select`"
                        @visible-change="handleAdderVisibleChange"
                        @keydown.esc.stop="closeSideAdder"
                        @change="handleSelectSideAffix(sideCfg.side, getSidePools(sideCfg.side)[0].id, $event)"
                      >
                        <el-option
                          v-for="opt in activeAdderCatalogOptions"
                          :key="opt.key"
                          :label="`[${opt.sourceLabel}] ≥${opt.tierBadge} ${opt.text}`"
                          :value="opt.key"
                        >
                          <div class="catalog-option-row">
                            <span class="catalog-opt-source">{{ opt.sourceLabel }}</span>
                            <b class="catalog-opt-tier">≥{{ opt.tierBadge }}</b>
                            <span class="catalog-opt-text">{{ opt.text }}</span>
                          </div>
                        </el-option>
                      </el-select>
                      <el-button
                        size="small"
                        text
                        class="affix-picker-cancel"
                        title="收起"
                        @click="closeSideAdder"
                      >
                        ×
                      </el-button>
                    </div>
                    <div v-else class="affix-add-trigger-row">
                      <button
                        type="button"
                        class="affix-add-trigger"
                        :data-testid="`${sideCfg.side}-add-trigger`"
                        :disabled="!draft.baseId || getSideActiveCount(sideCfg.side) >= MAX_SIDE_POOL_CANDIDATES"
                        :title="!draft.baseId ? '请先选择装备底材' : (getSideActiveCount(sideCfg.side) >= MAX_SIDE_POOL_CANDIDATES ? `${sideCfg.shortLabel}候选最多 ${MAX_SIDE_POOL_CANDIDATES} 条` : `添加${sideCfg.shortLabel}词缀`)"
                        @click="openSideAdder(sideCfg.side, getSidePools(sideCfg.side)[0].id)"
                      >
                        <span class="affix-add-plus">+</span>
                        <span>添加</span>
                      </button>
                      <button
                        v-if="getSidePools(sideCfg.side).length < getSideMaxCap(sideCfg.side)"
                        type="button"
                        class="affix-add-trigger is-subtle"
                        :data-testid="`${sideCfg.side}-add-pool-trigger`"
                        :disabled="!draft.baseId"
                        :title="!draft.baseId ? '请先选择装备底材' : `在同一侧新增独立匹配分组（如抗性池 + 攻速池）`"
                        @click="handleCreateSidePool(sideCfg.side)"
                      >
                        <span class="affix-add-plus">+</span>
                        <span>新增分组</span>
                      </button>
                      <small v-if="getSideActiveCount(sideCfg.side) >= MAX_SIDE_POOL_CANDIDATES" class="affix-limit-note">
                        {{ sideCfg.shortLabel }}候选上限 {{ MAX_SIDE_POOL_CANDIDATES }} 条
                      </small>
                    </div>
                  </div>
                </template>

                <!-- Multi-pool grouped layout (shown only after user adds a 2nd pool on this side) -->
                <template v-else>
                  <div class="pool-sub-list">
                    <div
                      v-for="pool in getSidePools(sideCfg.side)"
                      :key="pool.id"
                      class="pool-sub-box"
                      :data-pool-id="pool.id"
                    >
                      <div class="pool-sub-head">
                        <span class="pool-sub-title">{{ pool.label }}</span>
                        <div class="pool-sub-head-right">
                          <div
                            class="pool-stepper is-compact"
                            :data-testid="`pool-stepper-${pool.id}`"
                          >
                            <span class="stepper-prefix">达标</span>
                            <button
                              type="button"
                              class="stepper-btn"
                              :disabled="pool.targetCount <= pool.pinnedCount"
                              title="减少本组需达标数"
                              @click="handleStepPoolCount(pool, -1)"
                            >−</button>
                            <span class="stepper-val">{{ pool.targetCount }}</span>
                            <button
                              type="button"
                              class="stepper-btn"
                              :disabled="pool.targetCount >= pool.maxSelectableCount"
                              title="增加本组需达标数"
                              @click="handleStepPoolCount(pool, 1)"
                            >+</button>
                            <span class="stepper-total">/ {{ pool.enabledCount }}</span>
                          </div>
                          <button
                            v-if="pool.canRemove"
                            type="button"
                            class="pool-remove-btn"
                            :data-testid="`remove-pool-${pool.id}`"
                            title="删除此分组（组内词条并回主池）"
                            @click="handleRemoveSidePool(pool.id)"
                          >×</button>
                        </div>
                      </div>

                      <div v-if="pool.targets.length" class="affix-rows">
                        <div
                          v-for="target in pool.targets"
                          :key="target.id"
                          class="affix-row"
                          :class="{ 'is-disabled': !target.enabled, 'is-pinned': target.enabled && target.pinned }"
                          :data-target-id="target.id"
                        >
                          <el-checkbox
                            :model-value="target.enabled"
                            @change="optimizerStore.toggleExplicitTarget(target.id, $event)"
                          />
                          <button
                            type="button"
                            class="pin-btn"
                            :class="{ 'is-pinned': target.enabled && target.pinned }"
                            :disabled="!target.enabled"
                            :aria-pressed="String(Boolean(target.enabled && target.pinned))"
                            :title="target.pinned ? '已设为必选，点击取消' : '设为必选词条'"
                            :data-testid="`pin-btn-${target.id}`"
                            @click="handleToggleTargetPin(target.id)"
                          >
                            <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true">
                              <path d="M9.828.722a.5.5 0 0 1 .354.146l4.95 4.95a.5.5 0 0 1 0 .707c-.48.48-1.072.588-1.503.588-.177 0-.335-.018-.46-.039l-3.134 3.134a5.927 5.927 0 0 1 .16 1.013c.046.702-.032 1.687-.72 2.375a.5.5 0 0 1-.707 0l-2.829-2.828-3.182 3.182c-.195.195-1.219.902-1.414.707-.195-.195.512-1.22.707-1.414l3.182-3.182-2.828-2.829a.5.5 0 0 1 0-.707c.688-.688 1.673-.767 2.375-.72a5.922 5.922 0 0 1 1.013.16l3.134-3.133a2.772 2.772 0 0 1-.04-.461c0-.43.108-1.022.589-1.503a.5.5 0 0 1 .353-.146z"/>
                            </svg>
                          </button>
                          <div class="affix-main">
                            <div class="affix-text-line">
                              <span class="affix-desc">{{ target.text }}</span>
                            </div>
                            <div class="affix-badges">
                              <span
                                v-for="ch in (target.providerChannels?.length ? target.providerChannels.filter((c) => c !== '工艺') : [sourceLabel({ source: target.source })])"
                                :key="ch"
                                class="src-badge"
                              >{{ ch }}</span>
                              <span
                                v-if="optimizerStore.draft.variantMode === 'locked' && optimizerStore.draft.variant?.kind === 'fractured' && optimizerStore.draft.variant?.fracturedTierId === target.minTierId"
                                class="src-badge is-fractured"
                              >已锁定破裂胚子</span>
                              <span v-if="target.isCraftedOnSource" class="src-badge is-crafted">工艺专属</span>
                              <span v-else-if="target.canBenchCraft" class="src-badge is-benchable">可工艺收尾</span>
                              <span v-if="!target.enabled" class="src-badge is-ignored">已作为凑数剔除</span>
                            </div>
                          </div>

                          <el-tooltip
                            v-if="optimizerStore.valueMode"
                            content="性价比模式下忽略最低 T 级限制（任意 T 级即达标），关闭后恢复原设定"
                            placement="top"
                            :show-after="120"
                          >
                            <span class="tier-any-pill" data-testid="tier-any-pill">任意 T</span>
                          </el-tooltip>
                          <el-select
                            v-else
                            :model-value="target.minTierId"
                            size="small"
                            :disabled="!target.enabled || (target.availableTiers?.length || 0) <= 1"
                            class="tier-select"
                            @change="optimizerStore.setExplicitTargetMinTier(target.id, $event)"
                          >
                            <el-option
                              v-for="tierOpt in target.availableTiers"
                              :key="tierOpt.tierId"
                              :label="formatTargetTierSelectLabel(target, tierOpt)"
                              :value="tierOpt.tierId"
                            >
                              <div class="tier-option-row">
                                <b>{{ formatTargetTierSelectLabel(target, tierOpt) }}</b>
                                <span>{{ tierOpt.text }}</span>
                              </div>
                            </el-option>
                          </el-select>

                          <el-button
                            size="small"
                            text
                            type="danger"
                            class="remove-btn"
                            title="移除此词缀"
                            @click="optimizerStore.removeExplicitTarget(target.id)"
                          >
                            ×
                          </el-button>
                        </div>
                      </div>

                      <!-- Per-pool inline adder -->
                      <div class="affix-inline-adder">
                        <div
                          v-if="isAdderActive(sideCfg.side, pool.id)"
                          class="affix-inline-picker"
                        >
                          <el-select
                            :ref="(el) => setAdderSelectRef(sideCfg.side, pool.id, el)"
                            v-model="sideAdderSelection"
                            filterable
                            remote
                            size="small"
                            :loading="searchingCatalog"
                            :remote-method="handleSideCatalogSearch"
                            :placeholder="sideCfg.placeholder"
                            class="affix-picker-select"
                            :data-testid="`pool-affix-select-${pool.id}`"
                            @visible-change="handleAdderVisibleChange"
                            @keydown.esc.stop="closeSideAdder"
                            @change="handleSelectSideAffix(sideCfg.side, pool.id, $event)"
                          >
                            <el-option
                              v-for="opt in activeAdderCatalogOptions"
                              :key="opt.key"
                              :label="`[${opt.sourceLabel}] ≥${opt.tierBadge} ${opt.text}`"
                              :value="opt.key"
                            >
                              <div class="catalog-option-row">
                                <span class="catalog-opt-source">{{ opt.sourceLabel }}</span>
                                <b class="catalog-opt-tier">≥{{ opt.tierBadge }}</b>
                                <span class="catalog-opt-text">{{ opt.text }}</span>
                              </div>
                            </el-option>
                          </el-select>
                          <el-button
                            size="small"
                            text
                            class="affix-picker-cancel"
                            title="收起"
                            @click="closeSideAdder"
                          >
                            ×
                          </el-button>
                        </div>
                        <div v-else class="affix-add-trigger-row">
                          <button
                            type="button"
                            class="affix-add-trigger"
                            :data-testid="pool.index === 0 ? `${sideCfg.side}-add-trigger` : `pool-add-trigger-${pool.id}`"
                            :disabled="!draft.baseId || getSideActiveCount(sideCfg.side) >= MAX_SIDE_POOL_CANDIDATES"
                            :title="!draft.baseId ? '请先选择装备底材' : `向${pool.label}添加${sideCfg.shortLabel}词缀`"
                            @click="openSideAdder(sideCfg.side, pool.id)"
                          >
                            <span class="affix-add-plus">+</span>
                            <span>添加</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div
                    v-if="getSidePools(sideCfg.side).length < getSideMaxCap(sideCfg.side)"
                    class="affix-add-trigger-row pool-side-footer"
                  >
                    <button
                      type="button"
                      class="affix-add-trigger is-subtle"
                      :data-testid="`${sideCfg.side}-add-pool-trigger`"
                      :disabled="!draft.baseId"
                      @click="handleCreateSidePool(sideCfg.side)"
                    >
                      <span class="affix-add-plus">+</span>
                      <span>新增分组</span>
                    </button>
                  </div>
                </template>
              </div>

              <!-- Eldritch Implicits Group: fixed Exarch & Eater cohesive dual slots -->
              <div v-if="showEldritchSection" class="affix-group-box" data-affix-module="eldritch">
                <div class="affix-group-head">
                  <span class="group-tag is-eldritch">古灵隐式 (焚界者 / 灭界者 · 含 T5/T6 冲突石升阶)</span>
                </div>

                <div class="eldritch-slots">
                  <div
                    v-for="side in ELDRITCH_SIDES"
                    :key="side"
                    class="eldritch-slot-row"
                    :class="{ 'is-disabled': Boolean(draft.eldritchTargets?.[side]?.familyId && !draft.eldritchTargets[side].enabled) }"
                    :data-eldritch-slot="side"
                  >
                    <el-checkbox
                      class="eldritch-slot-check"
                      :model-value="Boolean(draft.eldritchTargets?.[side]?.enabled)"
                      :disabled="!draft.eldritchTargets?.[side]?.familyId"
                      :aria-label="`${eldritchSourceLabel(side)}启用开关`"
                      @change="handleToggleEldritch(side, $event)"
                    />
                    <span class="eldritch-side-badge" :class="`is-${side}`">
                      {{ eldritchSourceLabel(side) }}
                    </span>
                    <el-tooltip
                      v-if="optimizerStore.valueMode"
                      content="性价比模式下古灵隐式按最低档 T1 次级达标，关闭后恢复原设定"
                      placement="top"
                      :show-after="120"
                    >
                      <span class="tier-any-pill is-eldritch-any">任意档</span>
                    </el-tooltip>
                    <el-select
                      v-else
                      :model-value="getEldritchSlotTier(side)"
                      size="small"
                      :disabled="Boolean(draft.eldritchTargets?.[side]?.familyId && !draft.eldritchTargets[side].enabled)"
                      class="eldritch-tier-select"
                      @change="handleEldritchTierChange(side, $event)"
                    >
                      <el-option
                        v-for="t in 6"
                        :key="t"
                        :label="`T${t} ${ELDRITCH_TIER_LABELS[t]}`"
                        :value="t"
                      />
                    </el-select>
                    <el-select
                      :model-value="draft.eldritchTargets?.[side]?.familyId || ''"
                      filterable
                      remote
                      clearable
                      size="small"
                      :loading="eldritchUi[side].loading"
                      :remote-method="(q) => searchEldritchByQuery(side, q)"
                      :title="draft.eldritchTargets?.[side]?.text || ''"
                      placeholder="搜索古灵隐式效果"
                      class="eldritch-effect-select"
                      @focus="ensureEldritchLoaded(side)"
                      @change="handleEldritchFamilyChange(side, $event)"
                    >
                      <el-option
                        v-for="opt in eldritchOptionsMap[side]"
                        :key="opt.familyId"
                        :label="opt.exampleText || opt.displayName"
                        :value="opt.familyId"
                      />
                    </el-select>
                  </div>
                </div>
              </div>
            </div>

            <!-- Step 4: Execution & Auto-Sync Footer -->
            <div class="run-footer">
              <div class="run-buttons">
                <el-button
                  v-if="optimizerStore.planRunning"
                  type="danger"
                  plain
                  class="run-primary-btn"
                  @click="optimizerStore.cancelActivePlan()"
                >
                  停止路径计算
                </el-button>
                <el-button
                  v-else
                  type="primary"
                  class="run-primary-btn"
                  :disabled="!optimizerStore.canStartOptimization"
                  @click="optimizerStore.runOptimizationAndMarketQuote({ quoteMarket: true })"
                >
                  {{ optimizerStore.hasEvaluatedOnce ? '重新试算最优路径 & 对比市集' : '开始试算最优路径 & 对比市集' }}
                </el-button>
              </div>

              <div class="autosync-row">
                <el-switch v-model="optimizerStore.autoSyncEnabled" size="small" />
                <small>调整勾选词缀或 T 级门槛后自动同步重算</small>
                <span v-if="optimizerStore.dcRate > 0" class="dc-rate-chip">
                  1 D ≈ {{ Math.round(optimizerStore.dcRate) }} C
                </span>
              </div>
            </div>
          </div>
        </el-card>
      </el-col>

      <!-- Right Column: Instant-Buyout Market Comparison + Pure Read-Only Optimal Path Cards -->
      <el-col :xs="24" :lg="15" :xl="15" class="results-column">
        <CraftMarketCompareCard />
        <CraftOptimalPathCards @open-price-drawer="openPriceDrawer" />
      </el-col>
    </el-row>

    <!-- Paste Ctrl+C / PoB Finished Item Dialog -->
    <el-dialog
      v-model="pasteDialogVisible"
      title="粘贴成品装备文本（游戏内 Ctrl+C / PoB）"
      width="min(680px, 92vw)"
      append-to-body
    >
      <div class="paste-dialog-body">
        <p class="paste-tip">
          在流放之路 1 游戏内或 Path of Building 中悬停目标成品装备按 <kbd>Ctrl+C</kbd>，粘贴到下方即可自动提取底材、物等、势力/破裂变体、前后缀 T 级及古灵隐式（不会修改手动模拟工作台）。
        </p>

        <div class="paste-toolbar">
          <el-button size="small" type="primary" plain @click="readClipboardText">
            一键读取剪贴板
          </el-button>
          <el-button size="small" :disabled="!pasteRawText" @click="pasteRawText = ''">
            清空
          </el-button>
        </div>

        <el-input
          v-model="pasteRawText"
          type="textarea"
          :rows="10"
          resize="vertical"
          placeholder="在此粘贴 POE 游戏内 Ctrl+C（中文或英文）或 PoB 成品装备文本..."
          class="paste-textarea"
        />

        <el-alert
          v-if="optimizerStore.parseError"
          :title="optimizerStore.parseError"
          type="error"
          show-icon
          :closable="false"
        />
      </div>

      <template #footer>
        <div class="paste-dialog-footer">
          <el-button @click="pasteDialogVisible = false">取消</el-button>
          <el-button
            type="primary"
            :loading="optimizerStore.parseLoading"
            :disabled="!pasteRawText.trim()"
            @click="submitPasteTarget"
          >
            解析目标并开始试算
          </el-button>
        </div>
      </template>
    </el-dialog>

    <!-- Consumable & Base Price Management Drawer -->
    <CraftPriceDrawer v-model="priceDrawerVisible" />
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import PresetBar from '@/components/common/PresetBar.vue'
import { electronApi } from '@/api/electron.js'
import { MAX_SIDE_POOL_CANDIDATES, useCraftOptimizerStore } from '../craftOptimizerStore.js'
import {
  buildEldritchSlotOptions,
  buildSideCatalogOptions,
  formatTargetTierSelectLabel
} from '../optimizerAffixCatalog.js'
import CraftMarketCompareCard from './CraftMarketCompareCard.vue'
import CraftOptimalPathCards from './CraftOptimalPathCards.vue'
import CraftPriceDrawer from './CraftPriceDrawer.vue'
import {
  ELDRITCH_ITEM_CLASSES,
  ELDRITCH_TIER_LABELS,
  INFLUENCE_OPTIONS,
  eldritchSourceLabel,
  formatInfluences,
  itemClassLabel,
  sourceLabel
} from './craftLabels.js'

const ELDRITCH_SIDES = Object.freeze(['exarch', 'eater'])
const AFFIX_SIDE_MODULES = Object.freeze([
  {
    side: 'prefix',
    title: '前缀 (Prefixes)',
    shortLabel: '前缀',
    tagClass: 'is-prefix',
    placeholder: '搜索前缀词缀（如 生命、法术技能石、护盾、移动速度）'
  },
  {
    side: 'suffix',
    title: '后缀 (Suffixes)',
    shortLabel: '后缀',
    tagClass: 'is-suffix',
    placeholder: '搜索后缀词缀（如 抗性、暴击、攻速、施法速度、猫之势）'
  }
])

const props = defineProps({
  contextLabel: { type: String, default: '' },
  snapshotDetails: { type: String, default: '' },
  versionUnconfirmed: { type: Boolean, default: false },
  showDataUpdate: { type: Boolean, default: false },
  updatingData: { type: Boolean, default: false }
})

const emit = defineEmits(['update-data', 'cancel-update'])

const optimizerStore = useCraftOptimizerStore()
const draft = computed(() => optimizerStore.draft)
const valueModeModel = computed({
  get: () => optimizerStore.valueMode,
  set: (next) => optimizerStore.setValueMode(next)
})

const pasteDialogVisible = ref(false)
const pasteRawText = ref('')
const priceDrawerVisible = ref(false)
const showInlineBaseCosts = ref(false)

const activeAdderSide = ref('')
const activeAdderPoolId = ref('')
const sideAdderSelection = ref('')
const sideAdderQuery = ref('')
const adderSelectRefs = new Map()
const searchingCatalog = ref(false)
const catalogResult = ref(null)

const eldritchUi = reactive({
  exarch: { preferredTier: 4, loading: false, suggestions: [], lastQuery: '' },
  eater: { preferredTier: 4, loading: false, suggestions: [], lastQuery: '' }
})

let baseSearchTimer = null
let catalogSearchTimer = null
let adderCloseTimer = null
let adderHasOpened = false
let catalogReqSeq = 0
let cachedEmptyCatalogKey = ''
let cachedEmptyCatalogResult = null
const eldritchSearchTimers = { exarch: null, eater: null }
const eldritchReqSeqs = { exarch: 0, eater: 0 }

const isSpecialLockedOnly = computed(() => (
  draft.value.variant?.kind === 'influenced' || draft.value.variant?.kind === 'synthesized'
))

const supportsEldritch = computed(() => (
  ELDRITCH_ITEM_CLASSES.includes(draft.value.itemClass)
  && draft.value.variant?.kind !== 'influenced'
  && draft.value.variant?.kind !== 'synthesized'
))

const showEldritchSection = computed(() => Boolean(
  supportsEldritch.value
  || draft.value.eldritchTargets?.exarch
  || draft.value.eldritchTargets?.eater
))

const activeAdderCatalogOptions = computed(() => {
  const side = activeAdderSide.value === 'suffix' ? 'suffix' : 'prefix'
  const existingOnSide = side === 'suffix' ? optimizerStore.suffixTargets : optimizerStore.prefixTargets
  return buildSideCatalogOptions({
    catalogResult: catalogResult.value,
    side,
    existingTargets: existingOnSide.filter((t) => t.enabled !== false),
    targetPoolId: activeAdderPoolId.value,
    allowSameGroupInPool: true,
    itemClass: draft.value.itemClass,
    baseProfileId: catalogResult.value?.baseProfileId || '',
    activeInfluences: draft.value.variant?.influences || [],
    query: sideAdderQuery.value
  })
})

function getSidePools(side) {
  return side === 'suffix' ? optimizerStore.suffixPools : optimizerStore.prefixPools
}

function getSideRequiredSlots(side) {
  return side === 'suffix' ? optimizerStore.suffixRequiredSlots : optimizerStore.prefixRequiredSlots
}

function getSideMaxCap(side) {
  return optimizerStore.sideMaxAffixes?.[side] ?? 3
}

function getSideActiveCount(side) {
  return side === 'suffix' ? optimizerStore.activeSuffixCount : optimizerStore.activePrefixCount
}

function setAdderSelectRef(side, poolId, el) {
  const key = `${side}:${poolId}`
  if (el) adderSelectRefs.set(key, el)
  else adderSelectRefs.delete(key)
}

function isAdderActive(side, poolId) {
  return activeAdderSide.value === side && activeAdderPoolId.value === poolId
}

function handleStepPoolCount(pool, delta) {
  if (!pool) return
  const nextVal = Math.max(0, (Number(pool.targetCount) || 0) + delta)
  const res = optimizerStore.setPoolTargetCount(pool.id, nextVal)
  if (res && res.ok === false && res.reason) {
    ElMessage.warning(res.reason)
  }
}

function handleToggleTargetPin(targetId) {
  const res = optimizerStore.toggleTargetPinned(targetId)
  if (res && res.ok === false && res.reason) {
    ElMessage.warning(res.reason)
  }
}

function handleCreateSidePool(side) {
  const res = optimizerStore.createSidePool(side)
  if (res && res.ok === false && res.reason) {
    ElMessage.warning(res.reason)
  }
}

function handleRemoveSidePool(poolId) {
  if (activeAdderPoolId.value === poolId) {
    closeSideAdder()
  }
  const res = optimizerStore.removeSidePool(poolId)
  if (res && res.ok === false && res.reason) {
    ElMessage.warning(res.reason)
  }
}

const eldritchOptionsMap = computed(() => ({
  exarch: buildEldritchSlotOptions({
    suggestions: eldritchUi.exarch.suggestions,
    activeTarget: draft.value.eldritchTargets?.exarch,
    side: 'exarch',
    itemClass: draft.value.itemClass
  }),
  eater: buildEldritchSlotOptions({
    suggestions: eldritchUi.eater.suggestions,
    activeTarget: draft.value.eldritchTargets?.eater,
    side: 'eater',
    itemClass: draft.value.itemClass
  })
}))

function resetCatalogRequests() {
  clearTimeout(catalogSearchTimer)
  catalogReqSeq += 1
  searchingCatalog.value = false
  catalogResult.value = null
  cachedEmptyCatalogKey = ''
  cachedEmptyCatalogResult = null
}

function resetEldritchRequests({ resetTier = false } = {}) {
  for (const side of ELDRITCH_SIDES) {
    clearTimeout(eldritchSearchTimers[side])
    eldritchReqSeqs[side] += 1
    eldritchUi[side].loading = false
    eldritchUi[side].suggestions = []
    eldritchUi[side].lastQuery = ''
    if (resetTier) eldritchUi[side].preferredTier = 4
  }
}

watch(() => [draft.value.baseId, draft.value.itemLevel], () => {
  resetCatalogRequests()
  closeSideAdder()
})

watch(() => draft.value.itemClass, () => {
  resetEldritchRequests()
})

watch(() => optimizerStore.activePrefixCount, (count) => {
  if (count >= MAX_SIDE_POOL_CANDIDATES && activeAdderSide.value === 'prefix') {
    closeSideAdder()
  }
})

watch(() => optimizerStore.activeSuffixCount, (count) => {
  if (count >= MAX_SIDE_POOL_CANDIDATES && activeAdderSide.value === 'suffix') {
    closeSideAdder()
  }
})

onMounted(() => {
  void optimizerStore.initializeOptimizer()
})

onBeforeUnmount(() => {
  clearTimeout(baseSearchTimer)
  clearTimeout(catalogSearchTimer)
  clearTimeout(adderCloseTimer)
  clearTimeout(eldritchSearchTimers.exarch)
  clearTimeout(eldritchSearchTimers.eater)
})

function openPasteDialog() {
  optimizerStore.parseError = ''
  pasteDialogVisible.value = true
}

function openPriceDrawer() {
  priceDrawerVisible.value = true
}

async function readClipboardText() {
  optimizerStore.parseError = ''
  try {
    if (!navigator?.clipboard?.readText) {
      throw new Error('当前环境不支持自动读取剪贴板，请在文本框内按 Ctrl+V 粘贴')
    }
    const text = await navigator.clipboard.readText()
    if (!text || !text.trim()) {
      ElMessage.warning('剪贴板为空，请先在游戏内或 PoB 按 Ctrl+C 复制装备')
      return
    }
    pasteRawText.value = text
  } catch (error) {
    optimizerStore.parseError = error?.message || '读取剪贴板失败，请直接按 Ctrl+V 粘贴'
  }
}

async function submitPasteTarget() {
  if (!pasteRawText.value.trim()) return
  try {
    const parsed = await optimizerStore.parseTargetFromText(pasteRawText.value, { autoRun: true })
    pasteDialogVisible.value = false
    ElMessage.success(`已提取「${parsed.displayBaseName || parsed.baseName}」共 ${parsed.explicitTargets.length} 条显式词缀并开始试算`)
  } catch {
    // Error displayed inside pasteDialog via optimizerStore.parseError
  }
}

function handleResetDraft() {
  optimizerStore.resetManualDraft()
  resetCatalogRequests()
  resetEldritchRequests({ resetTier: true })
  closeSideAdder()
}

async function handleApplyPreset(presetId) {
  if (!presetId) return
  const res = await optimizerStore.applyPreset(presetId, { autoRun: false })
  if (!res?.ok) {
    ElMessage.warning(res?.reason || '加载预设失败')
    return
  }
  resetCatalogRequests()
  resetEldritchRequests({ resetTier: false })
  closeSideAdder()
  const costs = optimizerStore.baseCostInputs
  const hasSavedBaseCost = Boolean(
    costs.clean?.amount != null
    || costs.fractured?.amount != null
    || costs.influenced?.amount != null
    || costs.donor?.amount != null
    || Number(costs.dustPer10k?.amount) > 0
    || Number(costs.goldPer10k?.amount) > 0
  )
  showInlineBaseCosts.value = hasSavedBaseCost
  ElMessage.success(`已加载预设「${res.preset.name}」`)
}

async function handleCreatePreset() {
  if (!draft.value.baseId) {
    ElMessage.warning('请先选择装备底材或粘贴成品装备后再保存预设')
    return
  }
  try {
    const { value } = await ElMessageBox.prompt('输入预设名称，保存当前底材、词缀池、起手策略与底材单价设定', '保存目标预设', {
      inputValue: optimizerStore.suggestPresetName(),
      inputPlaceholder: '例如：召集法杖 +2 召唤生物',
      confirmButtonText: '保存',
      cancelButtonText: '取消',
      inputValidator: (val) => (String(val || '').trim() ? true : '预设名称不能为空')
    })
    const res = optimizerStore.savePreset(value)
    if (!res?.ok) {
      ElMessage.warning(res?.reason || '保存预设失败')
      return
    }
    ElMessage.success(`已保存预设「${res.preset.name}」`)
  } catch {
    // User cancelled prompt
  }
}

function handleOverwritePreset() {
  const current = optimizerStore.activePreset
  if (!current) return
  if (!draft.value.baseId) {
    ElMessage.warning('当前未选择装备底材，无法覆盖预设')
    return
  }
  const res = optimizerStore.savePreset(current.name, { overwriteId: current.id })
  if (!res?.ok) {
    ElMessage.warning(res?.reason || '更新预设失败')
    return
  }
  ElMessage.success(`已更新预设「${res.preset.name}」`)
}

async function handleRenamePreset() {
  const current = optimizerStore.activePreset
  if (!current) return
  try {
    const { value } = await ElMessageBox.prompt('请输入新的预设名称', '重命名预设', {
      inputValue: current.name,
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      inputValidator: (val) => (String(val || '').trim() ? true : '预设名称不能为空')
    })
    const res = optimizerStore.renamePreset(current.id, value)
    if (!res?.ok) {
      ElMessage.warning(res?.reason || '重命名预设失败')
      return
    }
    ElMessage.success(`预设已重命名为「${res.preset.name}」`)
  } catch {
    // User cancelled prompt
  }
}

async function handleDeletePreset() {
  const current = optimizerStore.activePreset
  if (!current) return
  try {
    await ElMessageBox.confirm(`确定删除预设「${current.name}」？删除后无法恢复。`, '删除预设', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消'
    })
    const res = optimizerStore.deletePreset(current.id)
    if (!res?.ok) {
      ElMessage.warning(res?.reason || '删除预设失败')
      return
    }
    ElMessage.success(`已删除预设「${current.name}」`)
  } catch {
    // User cancelled confirm
  }
}

function handleSearchBase(query = '') {
  clearTimeout(baseSearchTimer)
  baseSearchTimer = setTimeout(() => {
    void optimizerStore.searchBases({ query: String(query || ''), page: 1, pageSize: 80 })
  }, 180)
}

function handleSelectBase(baseId) {
  const found = optimizerStore.bases.find((b) => b.id === baseId)
  if (found) {
    optimizerStore.setBaseSelection(found, { autoSync: false })
  }
}

function handleLockedKindChange(nextKind) {
  if (nextKind === 'fractured') {
    const defaultTier = draft.value.variant?.fracturedTierId || optimizerStore.activeExplicitTargets[0]?.minTierId || null
    optimizerStore.setVariantConfig({ kind: 'fractured', fracturedTierId: defaultTier })
  } else if (nextKind === 'influenced') {
    const defaultInfs = draft.value.variant?.influences?.length ? draft.value.variant.influences : ['shaper']
    optimizerStore.setVariantConfig({ kind: 'influenced', influences: defaultInfs })
  } else {
    optimizerStore.setVariantConfig({ kind: nextKind })
  }
}

function toggleBaseCostUnit(kind) {
  const cur = optimizerStore.baseCostInputs[kind]?.unit || 'C'
  optimizerStore.setBaseCostInput(kind, { unit: cur === 'D' ? 'C' : 'D' })
}

async function loadCatalogAffixes(query = '') {
  if (!draft.value.baseId) return
  const normalizedQuery = String(query || '').trim()
  const baseKey = `${draft.value.baseId}|${draft.value.itemLevel}`
  if (!normalizedQuery && cachedEmptyCatalogKey === baseKey && cachedEmptyCatalogResult) {
    catalogResult.value = cachedEmptyCatalogResult
    return
  }
  const seq = ++catalogReqSeq
  searchingCatalog.value = true
  try {
    const result = await electronApi.crafting.searchModifierCatalog({
      baseId: draft.value.baseId,
      itemLevel: draft.value.itemLevel,
      query: normalizedQuery
    })
    if (seq !== catalogReqSeq) return
    catalogResult.value = result || { groups: [] }
    if (!normalizedQuery) {
      cachedEmptyCatalogKey = baseKey
      cachedEmptyCatalogResult = catalogResult.value
    }
  } finally {
    if (seq === catalogReqSeq) searchingCatalog.value = false
  }
}

async function openSideAdder(side, poolId = '') {
  if (!draft.value.baseId) return
  if (side === 'prefix' && optimizerStore.activePrefixCount >= MAX_SIDE_POOL_CANDIDATES) return
  if (side === 'suffix' && optimizerStore.activeSuffixCount >= MAX_SIDE_POOL_CANDIDATES) return
  const resolvedPoolId = poolId || getSidePools(side)[0]?.id || ''
  clearTimeout(adderCloseTimer)
  adderHasOpened = false
  sideAdderSelection.value = ''
  sideAdderQuery.value = ''
  activeAdderSide.value = side
  activeAdderPoolId.value = resolvedPoolId
  void loadCatalogAffixes('')
  await nextTick()
  const selectComp = adderSelectRefs.get(`${side}:${resolvedPoolId}`)
  selectComp?.focus?.()
  selectComp?.toggleMenu?.()
}

function closeSideAdder() {
  clearTimeout(adderCloseTimer)
  adderHasOpened = false
  activeAdderSide.value = ''
  activeAdderPoolId.value = ''
  sideAdderSelection.value = ''
  sideAdderQuery.value = ''
}

function handleAdderVisibleChange(visible) {
  clearTimeout(adderCloseTimer)
  if (visible) {
    adderHasOpened = true
    return
  }
  if (adderHasOpened && !sideAdderSelection.value) {
    adderCloseTimer = setTimeout(() => {
      if (!sideAdderSelection.value) closeSideAdder()
    }, 120)
  }
}

function handleSideCatalogSearch(query = '') {
  sideAdderQuery.value = String(query || '')
  clearTimeout(catalogSearchTimer)
  catalogSearchTimer = setTimeout(() => {
    void loadCatalogAffixes(sideAdderQuery.value)
  }, 180)
}

function handleSelectSideAffix(side, poolId, selectedKey) {
  if (!selectedKey) return
  const chosen = activeAdderCatalogOptions.value.find((o) => o.key === selectedKey)
  if (!chosen) return
  optimizerStore.addManualExplicitTarget({
    goalId: chosen.goalId,
    modifierId: chosen.modifierId,
    groupId: chosen.groupId,
    minTierId: chosen.minTierId,
    tierNumber: chosen.tier,
    tierName: chosen.tierName,
    affixType: chosen.affixType,
    poolId: poolId || activeAdderPoolId.value,
    pinned: false,
    name: chosen.name,
    text: chosen.text,
    source: chosen.source,
    isFracturedOnSource: false,
    isCraftedOnSource: chosen.isCraftedOnSource,
    enabled: true,
    availableTiers: chosen.availableTiers
  }, { poolId: poolId || activeAdderPoolId.value })
  closeSideAdder()
}

function getEldritchSlotTier(side) {
  return draft.value.eldritchTargets?.[side]?.tier || eldritchUi[side].preferredTier || 4
}

async function loadEldritchOptions(side, query = '') {
  const normalizedQuery = String(query || '').trim()
  const seq = ++eldritchReqSeqs[side]
  eldritchUi[side].loading = true
  eldritchUi[side].lastQuery = normalizedQuery
  try {
    const lookupTier = Math.max(1, Math.min(6, getEldritchSlotTier(side)))
    const res = await electronApi.crafting.searchEldritchImplicitSuggestions({
      query: normalizedQuery,
      source: side,
      tier: lookupTier,
      itemClass: draft.value.itemClass || '',
      limit: 100
    })
    if (seq !== eldritchReqSeqs[side]) return
    eldritchUi[side].suggestions = Array.isArray(res?.items) ? res.items : []
    return eldritchUi[side].suggestions
  } finally {
    if (seq === eldritchReqSeqs[side]) eldritchUi[side].loading = false
  }
}

function ensureEldritchLoaded(side) {
  if (!eldritchUi[side].suggestions.length || eldritchUi[side].lastQuery !== '') {
    void loadEldritchOptions(side, '')
  }
}

function searchEldritchByQuery(side, query = '') {
  clearTimeout(eldritchSearchTimers[side])
  eldritchSearchTimers[side] = setTimeout(() => {
    void loadEldritchOptions(side, query)
  }, 180)
}

async function handleEldritchTierChange(side, nextTier) {
  const tierNum = Math.max(1, Math.min(6, Math.trunc(Number(nextTier) || 4)))
  eldritchUi[side].preferredTier = tierNum
  const active = draft.value.eldritchTargets?.[side]
  if (active?.familyId) {
    const opt = eldritchOptionsMap.value[side].find((item) => item.familyId === active.familyId)
    const tiers = Array.isArray(opt?.tiers) && opt.tiers.length
      ? opt.tiers
      : (Array.isArray(active.tiers) ? active.tiers : null)
    const matchedTier = tiers?.find((entry) => Number(entry.tier) === tierNum) || null
    optimizerStore.setEldritchTarget(side, {
      tier: tierNum,
      ...(matchedTier ? { tierId: matchedTier.tierId, text: matchedTier.text } : {}),
      ...(tiers ? { tiers } : {})
    })
    if (!matchedTier) {
      const items = await loadEldritchOptions(side, '')
      const latestActive = draft.value.eldritchTargets?.[side]
      if (latestActive?.familyId === active.familyId && Number(latestActive.tier) === tierNum && Array.isArray(items)) {
        const refreshed = items.find((item) => item.familyId === active.familyId)
        const refreshedTier = refreshed?.tiers?.find((entry) => Number(entry.tier) === tierNum)
        if (refreshed || refreshedTier) {
          optimizerStore.setEldritchTarget(side, {
            tier: tierNum,
            tierId: refreshedTier?.tierId || refreshed?.tierId,
            text: refreshedTier?.text || refreshed?.exampleText || refreshed?.displayName,
            ...(Array.isArray(refreshed?.tiers) ? { tiers: refreshed.tiers } : {})
          }, { autoSync: false })
        }
      }
      return
    }
  }
  if (eldritchUi[side].suggestions.length) {
    void loadEldritchOptions(side, '')
  }
}

function handleEldritchFamilyChange(side, familyId) {
  if (!familyId) {
    optimizerStore.setEldritchTarget(side, null)
    if (eldritchUi[side].lastQuery !== '') {
      eldritchUi[side].suggestions = []
      eldritchUi[side].lastQuery = ''
    }
    return
  }
  const opt = eldritchOptionsMap.value[side].find((item) => item.familyId === familyId)
  const tier = getEldritchSlotTier(side)
  const matchedTier = Array.isArray(opt?.tiers) ? opt.tiers.find((entry) => Number(entry.tier) === tier) : null
  eldritchUi[side].preferredTier = tier
  optimizerStore.setEldritchTarget(side, {
    enabled: true,
    familyId: String(familyId),
    tier,
    tierId: matchedTier?.tierId || opt?.tierId,
    text: matchedTier?.text || opt?.exampleText || opt?.displayName || String(familyId),
    ...(Array.isArray(opt?.tiers) ? { tiers: opt.tiers } : {})
  })
  if (eldritchUi[side].lastQuery !== '') {
    eldritchUi[side].lastQuery = ''
    eldritchUi[side].suggestions = []
  }
}

function handleToggleEldritch(side, enabled) {
  if (!draft.value.eldritchTargets?.[side]?.familyId) return
  optimizerStore.setEldritchTarget(side, { enabled: Boolean(enabled) })
}

defineExpose({ openPasteDialog, openPriceDrawer })
</script>

<style scoped lang="less">
.craft-optimizer-panel {
  color: var(--text-primary);
}

.optimizer-grid {
  align-items: start;
}

.results-column {
  display: grid;
  gap: 14px;
}

.target-setup-card {
  border-color: var(--border-base);
  background: var(--surface-1);
  :deep(.el-card__header) { padding: 10px 14px; }
  :deep(.el-card__body) { padding: 12px 14px; }
}

.setup-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.setup-title-group {
  display: grid;
  gap: 3px;
  min-width: 0;
  b {
    font-size: 14px;
    color: var(--text-primary);
  }
}

.setup-context-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}

.setup-context-meta {
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.3;
  cursor: help;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.context-update-btn {
  padding: 0 2px;
  height: auto;
  font-size: 11.5px;
}

.preset-strip {
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-lighter);
}

.optimizer-preset-bar {
  width: 100%;
}

.preset-strip-label {
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.preset-overwrite-btn {
  flex-shrink: 0;
  padding: 0 8px;
}

.setup-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.override-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  margin-left: 4px;
  padding: 0 4px;
  border-radius: 8px;
  font-size: 10px;
  font-weight: 700;
  font-family: var(--font-numeric);
  background: var(--brand-color);
  color: var(--brand-on-color, #15110a);
}

.setup-body {
  display: grid;
  gap: 12px;
}

.form-section {
  display: grid;
  gap: 8px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-lighter);
}

.base-ilvl-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 108px;
  gap: 8px;
  align-items: end;
}

.field-item {
  display: grid;
  gap: 4px;
  label {
    font-size: 12px;
    color: var(--text-secondary);
  }
  :deep(.el-select),
  :deep(.el-input-number) {
    width: 100%;
  }
}

.base-opt-sub {
  float: right;
  margin-left: 10px;
  font-size: 11px;
  color: var(--text-secondary);
}

.base-meta-pills {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.meta-pill {
  padding: 2px 7px;
  border-radius: 4px;
  font-size: 11px;
  background: var(--el-fill-color-light);
  border: 1px solid var(--border-lighter);
  color: var(--text-regular);
  &.is-influence {
    color: var(--brand-color);
    border-color: var(--el-color-primary-light-5);
    background: var(--el-color-primary-light-9);
  }
}

.section-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  label {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-regular);
  }
}

.sync-hint {
  font-size: 11px;
  color: var(--text-secondary);
}

.variant-mode-group {
  display: flex;
  flex-wrap: wrap;
}

.variant-mode-group :deep(.el-radio-button__original-radio:checked + .el-radio-button__inner),
.locked-kind-row :deep(.el-radio-button__original-radio:checked + .el-radio-button__inner) {
  color: #ffffff;
  font-weight: 600;
  text-shadow: 0 1px 1px rgba(0, 0, 0, 0.25);
}

.locked-variant-box,
.inline-base-costs {
  display: grid;
  gap: 8px;
  padding: 9px 10px;
  border-radius: 5px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-2);
}

.locked-kind-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  small { font-size: 11.5px; color: var(--text-secondary); }
}

.locked-sub-control :deep(.el-select) {
  width: 100%;
}

.inline-base-costs {
  grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
}

.inline-cost-field {
  display: grid;
  gap: 4px;
  label {
    font-size: 11px;
    color: var(--text-secondary);
  }
}

.unit-static-label {
  flex-shrink: 0;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--surface-1);
  border: 1px solid var(--border-base);
}

.cost-control {
  display: flex;
  align-items: center;
  gap: 4px;
  :deep(.el-input-number) { flex: 1; width: auto; }
}

.unit-toggle-btn {
  min-width: 32px;
  padding: 0 7px;
  font-family: var(--font-numeric);
  font-weight: 700;
}

.affix-group-box {
  display: grid;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-2);
}

.affix-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  small {
    font-size: 11px;
    font-family: var(--font-numeric);
    color: var(--text-secondary);
    &.is-over { color: var(--el-color-danger); font-weight: 700; }
  }
}

.group-tag {
  font-size: 11.5px;
  font-weight: 700;
  &.is-prefix { color: var(--el-color-info); }
  &.is-suffix { color: var(--brand-color); }
  &.is-eldritch { color: var(--pob-craft-text, var(--el-color-info)); }
}

.affix-rows {
  display: grid;
  gap: 5px;
}

.affix-row {
  display: grid;
  grid-template-columns: auto 20px minmax(0, 1fr) 92px 24px;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 5px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-1);
  transition: opacity 0.12s ease, border-color 0.14s ease;

  &:hover .pin-btn:not(:disabled) {
    opacity: 0.85;
  }

  &.is-pinned {
    border-color: var(--el-color-primary-light-5);
  }

  &.is-disabled {
    opacity: 0.56;
    .affix-desc { text-decoration: line-through; }
  }
}

.pin-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  opacity: 0.16;
  cursor: pointer;
  transition: opacity 0.14s ease, color 0.14s ease, background-color 0.14s ease;

  &:hover:not(:disabled),
  &:focus-visible {
    opacity: 1;
    color: var(--brand-color);
    background: var(--el-color-primary-light-9);
    outline: none;
  }

  &.is-pinned {
    opacity: 1;
    color: var(--brand-color);
    background: var(--el-color-primary-light-9);
  }

  &:disabled {
    opacity: 0.1;
    cursor: not-allowed;
  }
}

.pool-head-controls {
  display: flex;
  align-items: center;
  gap: 6px;
}

.pool-stepper {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-1);
  font-size: 11px;
  font-family: var(--font-numeric);
  color: var(--text-secondary);

  &.is-over {
    border-color: var(--el-color-danger);
    color: var(--el-color-danger);
    .stepper-val { color: var(--el-color-danger); }
  }
}

.stepper-prefix {
  font-family: inherit;
  margin-right: 1px;
  color: var(--text-secondary);
}

.stepper-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 1px solid var(--border-lighter);
  border-radius: 3px;
  background: var(--surface-2);
  color: var(--text-regular);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition: color 0.12s ease, border-color 0.12s ease;

  &:hover:not(:disabled) {
    color: var(--brand-color);
    border-color: var(--brand-color);
  }

  &:disabled {
    opacity: 0.36;
    cursor: not-allowed;
  }
}

.stepper-val {
  min-width: 12px;
  text-align: center;
  font-weight: 700;
  color: var(--text-primary);
}

.stepper-total {
  color: var(--text-secondary);
}

.pool-approx-tip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 1px solid var(--border-base);
  background: var(--surface-1);
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 700;
  cursor: help;
}

.pool-sub-list {
  display: grid;
  gap: 8px;
}

.pool-sub-box {
  display: grid;
  gap: 6px;
  padding: 7px 8px;
  border-radius: 5px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-1);
}

.pool-sub-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.pool-sub-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-regular);
}

.pool-sub-head-right {
  display: flex;
  align-items: center;
  gap: 5px;
}

.pool-remove-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;

  &:hover {
    color: var(--el-color-danger);
    background: var(--el-color-danger-light-9);
  }
}

.pool-side-footer {
  padding-top: 2px;
}

.affix-add-trigger.is-subtle {
  border-style: dotted;
  color: var(--text-secondary);
}

.affix-main {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.affix-desc {
  font-size: 12px;
  line-height: 1.4;
  color: var(--text-primary);
  word-break: break-word;
}

.affix-badges {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.src-badge {
  padding: 0 5px;
  border-radius: 3px;
  font-size: 10.5px;
  background: var(--el-fill-color-light);
  color: var(--text-secondary);
  &.is-fractured {
    color: var(--brand-color);
    background: var(--el-color-primary-light-9);
    border: 1px solid var(--el-color-primary-light-7);
  }
  &.is-crafted {
    color: var(--pob-crafted-native-text, var(--el-color-info));
    background: var(--pob-crafted-native-bg, var(--el-color-info-light-9));
  }
  &.is-benchable {
    color: var(--el-color-success);
    background: var(--el-color-success-light-9);
    border: 1px solid var(--el-color-success-light-7);
  }
  &.is-ignored {
    color: var(--el-color-warning);
  }
}

.affixes-section {
  padding-bottom: 2px;
  border-bottom: none;
}

.tier-select {
  width: 92px;
}

.tier-option-row {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 440px;
  b {
    flex-shrink: 0;
    color: var(--brand-color);
    font-family: var(--font-numeric);
  }
  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12px;
  }
}

.remove-btn {
  padding: 0;
  min-height: 22px;
  font-size: 15px;
}

.affix-inline-adder {
  min-width: 0;
}

.affix-add-trigger-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 26px;
}

.affix-add-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px dashed var(--border-base);
  background: transparent;
  color: var(--text-regular);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition: color 0.14s ease, border-color 0.14s ease, background-color 0.14s ease;

  &:hover:not(:disabled) {
    color: var(--brand-color);
    border-color: var(--brand-color);
    background: var(--surface-1);
  }

  &:focus-visible {
    outline: 1px solid var(--brand-color);
    outline-offset: 1px;
  }

  &:disabled {
    opacity: 0.48;
    cursor: not-allowed;
  }
}

.affix-add-plus {
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
}

.affix-limit-note {
  font-size: 11px;
  color: var(--text-secondary);
}

.affix-inline-picker {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  width: 100%;
}

.affix-picker-select {
  flex: 1;
  min-width: 0;
  width: 100%;
}

.affix-picker-cancel {
  flex-shrink: 0;
  padding: 0 4px;
  min-height: 24px;
  font-size: 14px;
  color: var(--text-secondary);
}

.catalog-option-row {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 440px;
  min-width: 0;
}

.catalog-opt-source {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: 3px;
  font-size: 10.5px;
  line-height: 18px;
  background: var(--el-fill-color-light);
  color: var(--text-secondary);
}

.catalog-opt-tier {
  flex-shrink: 0;
  font-size: 11.5px;
  font-family: var(--font-numeric);
  color: var(--brand-color);
}

.catalog-opt-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}

.eldritch-slots {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.eldritch-slot-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  width: 100%;
  transition: opacity 0.12s ease;

  &.is-disabled {
    opacity: 0.56;
  }
}

.eldritch-slot-check {
  flex-shrink: 0;
  height: 24px;
  margin-right: 0;
}

.eldritch-side-badge {
  flex-shrink: 0;
  width: 48px;
  height: 24px;
  line-height: 22px;
  text-align: center;
  border-radius: 4px;
  border: 1px solid var(--border-base);
  background: var(--surface-1);
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;

  &.is-exarch {
    color: var(--el-color-danger);
    border-color: var(--el-color-danger-light-5);
    background: var(--el-color-danger-light-9);
  }

  &.is-eater {
    color: var(--el-color-info);
    border-color: var(--el-color-info-light-5);
    background: var(--el-color-info-light-9);
  }
}

.eldritch-tier-select {
  flex-shrink: 0;
  width: 86px;
}

.eldritch-effect-select {
  flex: 1;
  min-width: 0;
  width: 0;
}

.run-footer {
  display: grid;
  gap: 8px;
}

.run-primary-btn {
  width: 100%;
  font-weight: 600;
}

.autosync-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  small {
    font-size: 11.5px;
    color: var(--text-secondary);
  }
}

.dc-rate-chip {
  margin-left: auto;
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 11px;
  font-family: var(--font-numeric);
  background: var(--el-fill-color-light);
  color: var(--brand-color);
}

.paste-dialog-body {
  display: grid;
  gap: 10px;
}

.paste-tip {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-regular);
  kbd {
    padding: 1px 5px;
    border-radius: 3px;
    border: 1px solid var(--border-base);
    background: var(--el-fill-color-light);
    font-family: var(--font-numeric);
    font-size: 11px;
  }
}

.paste-toolbar {
  display: flex;
  gap: 8px;
}

.paste-textarea :deep(textarea) {
  font-family: var(--font-numeric);
  font-size: 12px;
  line-height: 1.45;
}

.paste-dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.value-mode-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.value-mode-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
  user-select: none;
}

.tier-any-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  padding: 0 8px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
  background: var(--el-fill-color-light);
  border: 1px solid var(--border-lighter);
  white-space: nowrap;
  &.is-eldritch-any {
    min-width: 78px;
  }
}

@media (max-width: 650px) {
  .inline-base-costs {
    grid-template-columns: 1fr;
  }
  .affix-row {
    grid-template-columns: auto 18px minmax(0, 1fr) 82px 22px;
  }
}
</style>
