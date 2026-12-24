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
                  <span v-if="optimizerStore.overrideCount > 0" class="override-dot">
                    {{ optimizerStore.overrideCount }}
                  </span>
                </el-button>
              </div>
            </div>
          </template>

          <div class="setup-body">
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
                <label>目标词缀与最低可接受 T 级</label>
                <small class="sync-hint">取消勾选可剔除凑数词缀 · 同步过滤市集查价</small>
              </div>

              <el-alert
                v-if="optimizerStore.targetValidationWarning"
                :title="optimizerStore.targetValidationWarning"
                type="warning"
                show-icon
                :closable="false"
              />

              <!-- Prefixes Group -->
              <div class="affix-group-box">
                <div class="affix-group-head">
                  <span class="group-tag is-prefix">前缀 (Prefixes)</span>
                  <small :class="{ 'is-over': optimizerStore.activePrefixCount > 3 }">
                    已勾选 {{ optimizerStore.activePrefixCount }} / 3
                  </small>
                </div>

                <div v-if="optimizerStore.prefixTargets.length" class="affix-rows">
                  <div
                    v-for="target in optimizerStore.prefixTargets"
                    :key="target.id"
                    class="affix-row"
                    :class="{ 'is-disabled': !target.enabled }"
                  >
                    <el-checkbox
                      :model-value="target.enabled"
                      @change="optimizerStore.toggleExplicitTarget(target.id, $event)"
                    />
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

                    <el-select
                      :model-value="target.minTierId"
                      size="small"
                      :disabled="!target.enabled || (target.availableTiers?.length || 0) <= 1"
                      class="tier-select"
                      @change="optimizerStore.setExplicitTargetMinTier(target.id, $event)"
                    >
                      <el-option
                        v-for="tierOpt in target.availableTiers"
                        :key="tierOpt.tierId"
                        :label="tierOpt.tier > 0 ? `≥ T${tierOpt.tier}` : `≥ ${tierOpt.tierName || 'T0'}`"
                        :value="tierOpt.tierId"
                      >
                        <div class="tier-option-row">
                          <b>{{ tierOpt.tier > 0 ? `≥ T${tierOpt.tier}` : `≥ ${tierOpt.tierName || 'T0'}` }}</b>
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
                <div v-else class="affix-empty-hint">暂无前缀目标（并非必须，可在下方手动添加）</div>
              </div>

              <!-- Suffixes Group -->
              <div class="affix-group-box">
                <div class="affix-group-head">
                  <span class="group-tag is-suffix">后缀 (Suffixes)</span>
                  <small :class="{ 'is-over': optimizerStore.activeSuffixCount > 3 }">
                    已勾选 {{ optimizerStore.activeSuffixCount }} / 3
                  </small>
                </div>

                <div v-if="optimizerStore.suffixTargets.length" class="affix-rows">
                  <div
                    v-for="target in optimizerStore.suffixTargets"
                    :key="target.id"
                    class="affix-row"
                    :class="{ 'is-disabled': !target.enabled }"
                  >
                    <el-checkbox
                      :model-value="target.enabled"
                      @change="optimizerStore.toggleExplicitTarget(target.id, $event)"
                    />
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

                    <el-select
                      :model-value="target.minTierId"
                      size="small"
                      :disabled="!target.enabled || (target.availableTiers?.length || 0) <= 1"
                      class="tier-select"
                      @change="optimizerStore.setExplicitTargetMinTier(target.id, $event)"
                    >
                      <el-option
                        v-for="tierOpt in target.availableTiers"
                        :key="tierOpt.tierId"
                        :label="tierOpt.tier > 0 ? `≥ T${tierOpt.tier}` : `≥ ${tierOpt.tierName || 'T0'}`"
                        :value="tierOpt.tierId"
                      >
                        <div class="tier-option-row">
                          <b>{{ tierOpt.tier > 0 ? `≥ T${tierOpt.tier}` : `≥ ${tierOpt.tierName || 'T0'}` }}</b>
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
                <div v-else class="affix-empty-hint">暂无后缀目标（可在下方搜索添加）</div>
              </div>

              <!-- Eldritch Implicits Group (4-slot non-influenced armour or parsed items) -->
              <div v-if="showEldritchSection" class="affix-group-box">
                <div class="affix-group-head">
                  <span class="group-tag is-eldritch">古灵隐式 (焚界者 / 灭界者 · 含 T5/T6 冲突石升阶)</span>
                </div>

                <div v-if="draft.eldritchTargets?.exarch || draft.eldritchTargets?.eater" class="affix-rows">
                  <template v-for="side in ['exarch', 'eater']" :key="side">
                    <div
                      v-if="draft.eldritchTargets?.[side]"
                      class="affix-row"
                      :class="{ 'is-disabled': !draft.eldritchTargets[side].enabled }"
                    >
                      <el-checkbox
                        :model-value="draft.eldritchTargets[side].enabled"
                        @change="optimizerStore.setEldritchTarget(side, { enabled: $event })"
                      />
                      <div class="affix-main">
                        <span class="affix-desc">{{ draft.eldritchTargets[side].text }}</span>
                        <div class="affix-badges">
                          <span class="src-badge">{{ eldritchSourceLabel(side) }}</span>
                        </div>
                      </div>

                      <el-select
                        :model-value="draft.eldritchTargets[side].tier"
                        size="small"
                        :disabled="!draft.eldritchTargets[side].enabled"
                        class="tier-select eldritch-tier-select"
                        @change="optimizerStore.setEldritchTarget(side, { tier: $event })"
                      >
                        <el-option
                          v-for="t in 6"
                          :key="t"
                          :label="`≥ T${t} ${ELDRITCH_TIER_LABELS[t]}`"
                          :value="t"
                        />
                      </el-select>

                      <el-button
                        size="small"
                        text
                        type="danger"
                        class="remove-btn"
                        @click="optimizerStore.setEldritchTarget(side, null)"
                      >
                        ×
                      </el-button>
                    </div>
                  </template>
                </div>
                <div v-else class="affix-empty-hint">未设置古灵隐式目标（防具可选配 T1~T6 焚界/灭界隐式）</div>
              </div>

              <!-- Manual Add Explicit Affix Picker -->
              <div v-if="draft.baseId" class="manual-add-box">
                <label>+ 手动搜索添加显式目标词缀</label>
                <div class="manual-add-row">
                  <el-select
                    v-model="selectedAddKey"
                    filterable
                    remote
                    clearable
                    size="small"
                    :loading="searchingCatalog"
                    :remote-method="searchCatalogAffixes"
                    placeholder="输入词缀关键词（如 生命、法术技能石、暴击、速度）"
                    class="grow-select"
                    @focus="ensureCatalogLoaded"
                  >
                    <el-option
                      v-for="opt in catalogOptions"
                      :key="opt.key"
                      :label="`[${opt.sourceLabel}·${opt.affixType === 'suffix' ? '后' : '前'}] ≥T${opt.tier} ${opt.text}`"
                      :value="opt.key"
                    />
                  </el-select>
                  <el-button
                    size="small"
                    type="primary"
                    plain
                    :disabled="!selectedAddKey"
                    @click="confirmAddExplicitTarget"
                  >
                    添加
                  </el-button>
                </div>

                <!-- Manual Add Eldritch Implicit Picker (for 4-slot armour) -->
                <div v-if="supportsEldritch" class="manual-eldritch-adder">
                  <label>+ 添加防具古灵隐式目标</label>
                  <div class="manual-add-row">
                    <el-select
                      v-model="eldritchDraft.source"
                      size="small"
                      class="eldritch-side-select"
                      @change="loadEldritchOptions('')"
                    >
                      <el-option label="焚界者" value="exarch" />
                      <el-option label="灭界者" value="eater" />
                    </el-select>
                    <el-select
                      v-model="eldritchDraft.tier"
                      size="small"
                      class="eldritch-lvl-select"
                    >
                      <el-option
                        v-for="t in 6"
                        :key="t"
                        :label="`T${t} ${ELDRITCH_TIER_LABELS[t]}`"
                        :value="t"
                      />
                    </el-select>
                    <el-select
                      v-model="eldritchDraft.familyId"
                      filterable
                      remote
                      clearable
                      size="small"
                      :loading="searchingEldritch"
                      :remote-method="searchEldritchByQuery"
                      placeholder="搜索古灵隐式效果"
                      class="grow-select"
                      @focus="ensureEldritchLoaded"
                    >
                      <el-option
                        v-for="opt in eldritchSuggestions"
                        :key="opt.familyId"
                        :label="opt.exampleText || opt.displayName"
                        :value="opt.familyId"
                      />
                    </el-select>
                    <el-button
                      size="small"
                      type="primary"
                      plain
                      :disabled="!eldritchDraft.familyId"
                      @click="confirmAddEldritchTarget"
                    >
                      设置
                    </el-button>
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
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { electronApi } from '@/api/electron.js'
import { useCraftOptimizerStore } from '../craftOptimizerStore.js'
import CraftMarketCompareCard from './CraftMarketCompareCard.vue'
import CraftOptimalPathCards from './CraftOptimalPathCards.vue'
import CraftPriceDrawer from './CraftPriceDrawer.vue'
import {
  ELDRITCH_ITEM_CLASSES,
  ELDRITCH_TIER_LABELS,
  INFLUENCE_OPTIONS,
  catalogSourceLabel,
  eldritchSourceLabel,
  formatInfluences,
  itemClassLabel,
  sourceLabel
} from './craftLabels.js'

const optimizerStore = useCraftOptimizerStore()
const draft = computed(() => optimizerStore.draft)

const pasteDialogVisible = ref(false)
const pasteRawText = ref('')
const priceDrawerVisible = ref(false)
const showInlineBaseCosts = ref(false)

const selectedAddKey = ref('')
const searchingCatalog = ref(false)
const catalogOptions = ref([])

const eldritchDraft = reactive({
  source: 'exarch',
  tier: 4,
  familyId: ''
})
const searchingEldritch = ref(false)
const eldritchSuggestions = ref([])

let baseSearchTimer = null
let catalogSearchTimer = null
let eldritchSearchTimer = null
let catalogReqSeq = 0
let eldritchReqSeq = 0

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

watch(() => [draft.value.baseId, draft.value.itemLevel], () => {
  catalogOptions.value = []
  selectedAddKey.value = ''
})

onMounted(() => {
  void optimizerStore.initializeOptimizer()
})

onBeforeUnmount(() => {
  clearTimeout(baseSearchTimer)
  clearTimeout(catalogSearchTimer)
  clearTimeout(eldritchSearchTimer)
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
  catalogOptions.value = []
  selectedAddKey.value = ''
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
  const seq = ++catalogReqSeq
  searchingCatalog.value = true
  try {
    const result = await electronApi.crafting.searchModifierCatalog({
      baseId: draft.value.baseId,
      itemLevel: draft.value.itemLevel,
      query: String(query || '')
    })
    if (seq !== catalogReqSeq) return
    const opts = []
    for (const group of (result?.groups || [])) {
      for (const side of ['prefix', 'suffix']) {
        for (const family of (group[side] || [])) {
          const familyAvailableTiers = (family.tiers || [])
            .filter((t) => t.available !== false)
            .map((t) => ({
              tierId: t.id,
              tier: t.tier ?? 1,
              tierName: t.displayName || t.name || `T${t.tier ?? 1}`,
              text: t.displayText || t.text,
              requiredLevel: t.requiredLevel || 1,
              values: t.values || []
            }))
          for (const tier of (family.tiers || [])) {
            if (tier.available === false) continue
            opts.push({
              key: `${group.id}|${tier.modifierId}|${tier.id}`,
              goalId: tier.id,
              modifierId: tier.modifierId,
              minTierId: tier.id,
              tier: tier.tier ?? 1,
              tierName: tier.displayName || tier.name || `T${tier.tier ?? 1}`,
              affixType: family.affixType || side,
              name: family.displayName || family.name || tier.displayText || tier.text,
              text: tier.displayText || tier.text,
              source: group.id === 'base' ? 'natural' : group.id,
              sourceLabel: catalogSourceLabel(group.id),
              isCraftedOnSource: group.id === 'crafted',
              availableTiers: familyAvailableTiers
            })
            if (opts.length >= 140) break
          }
          if (opts.length >= 140) break
        }
        if (opts.length >= 140) break
      }
      if (opts.length >= 140) break
    }
    catalogOptions.value = opts
  } finally {
    if (seq === catalogReqSeq) searchingCatalog.value = false
  }
}

function ensureCatalogLoaded() {
  if (!catalogOptions.value.length && draft.value.baseId) {
    void loadCatalogAffixes('')
  }
}

function searchCatalogAffixes(query = '') {
  clearTimeout(catalogSearchTimer)
  catalogSearchTimer = setTimeout(() => {
    void loadCatalogAffixes(query)
  }, 200)
}

function confirmAddExplicitTarget() {
  const chosen = catalogOptions.value.find((o) => o.key === selectedAddKey.value)
  if (!chosen) return
  optimizerStore.addManualExplicitTarget({
    goalId: chosen.goalId,
    modifierId: chosen.modifierId,
    minTierId: chosen.minTierId,
    tierNumber: chosen.tier,
    tierName: chosen.tierName,
    affixType: chosen.affixType,
    name: chosen.name,
    text: chosen.text,
    source: chosen.source,
    isFracturedOnSource: false,
    isCraftedOnSource: chosen.isCraftedOnSource,
    enabled: true,
    availableTiers: chosen.availableTiers
  })
  selectedAddKey.value = ''
}

async function loadEldritchOptions(query = '') {
  const seq = ++eldritchReqSeq
  searchingEldritch.value = true
  try {
    const lookupTier = Math.max(1, Math.min(4, eldritchDraft.tier || 4))
    const res = await electronApi.crafting.searchEldritchImplicitSuggestions({
      query: String(query || ''),
      source: eldritchDraft.source,
      tier: lookupTier,
      limit: 60
    })
    if (seq !== eldritchReqSeq) return
    eldritchSuggestions.value = Array.isArray(res?.items) ? res.items : []
  } finally {
    if (seq === eldritchReqSeq) searchingEldritch.value = false
  }
}

function ensureEldritchLoaded() {
  if (!eldritchSuggestions.value.length) {
    void loadEldritchOptions('')
  }
}

function searchEldritchByQuery(query = '') {
  clearTimeout(eldritchSearchTimer)
  eldritchSearchTimer = setTimeout(() => {
    void loadEldritchOptions(query)
  }, 200)
}

function confirmAddEldritchTarget() {
  const opt = eldritchSuggestions.value.find((item) => item.familyId === eldritchDraft.familyId)
  if (!opt) return
  optimizerStore.setEldritchTarget(eldritchDraft.source, {
    enabled: true,
    familyId: opt.familyId,
    tier: eldritchDraft.tier,
    text: opt.displayName || opt.exampleText || opt.familyId
  })
  eldritchDraft.familyId = ''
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

.setup-title-group b {
  font-size: 14px;
  color: var(--text-primary);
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
  grid-template-columns: auto minmax(0, 1fr) 92px 24px;
  align-items: center;
  gap: 7px;
  padding: 6px 8px;
  border-radius: 5px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-1);
  transition: opacity 0.12s ease;

  &.is-disabled {
    opacity: 0.56;
    .affix-desc { text-decoration: line-through; }
  }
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

.tier-select {
  width: 92px;
  &.eldritch-tier-select { width: 106px; }
}

.affix-row:has(.eldritch-tier-select) {
  grid-template-columns: auto minmax(0, 1fr) 106px 24px;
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

.affix-empty-hint {
  font-size: 11.5px;
  color: var(--text-secondary);
  padding: 2px 0;
}

.manual-add-box {
  display: grid;
  gap: 6px;
  padding-top: 4px;
  label {
    font-size: 11.5px;
    color: var(--text-secondary);
  }
}

.manual-eldritch-adder {
  display: grid;
  gap: 4px;
  padding-top: 4px;
}

.manual-add-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.grow-select {
  flex: 1;
  min-width: 150px;
}

.eldritch-side-select {
  width: 84px;
}

.eldritch-lvl-select {
  width: 88px;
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

@media (max-width: 650px) {
  .inline-base-costs {
    grid-template-columns: 1fr;
  }
  .affix-row {
    grid-template-columns: auto minmax(0, 1fr) 82px 22px;
  }
}
</style>
