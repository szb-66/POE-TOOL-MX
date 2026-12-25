<template>
  <el-card class="optimal-paths-card" shadow="never">
    <template #header>
      <div class="paths-header">
        <div class="paths-title-group">
          <b class="paths-title">3.30.0 推荐做装路线与步骤详单</b>
          <el-tag size="small" type="info">纯只读步骤树 · 耗材采购清单</el-tag>
          <el-tag
            v-if="statusBadge"
            size="small"
            :type="statusBadge.type"
          >
            {{ statusBadge.label }}
          </el-tag>
        </div>
        <small v-if="planResult?.candidatesEvaluated" class="evaluated-count">
          已评估 {{ planResult.candidatesEvaluated }} 条候选策略
        </small>
      </div>
    </template>

    <el-alert
      v-if="optimizerStore.planError"
      :title="optimizerStore.planError"
      type="error"
      show-icon
      :closable="false"
      class="paths-alert"
    />

    <template v-if="plans.length">
      <!-- P2-1: Lightweight cross-variant savings hint when locked fractured base is far more expensive than auto clean base -->
      <div
        v-if="planResult?.variantSwitchHint"
        class="variant-switch-hint"
        data-testid="variant-switch-hint"
      >
        <span class="variant-switch-tag">跨变体参考</span>
        <span class="variant-switch-text">{{ planResult.variantSwitchHint.summary }}</span>
        <el-button
          size="small"
          plain
          class="variant-switch-btn"
          @click="handleSwitchToAutoVariant"
        >
          切回自动寻优
        </el-button>
      </div>

      <!-- Top-1 Recommended Route Card (Full-width, step-by-step rows) -->
      <div class="routes-stack">
        <section
          v-if="primaryPlan"
          class="route-plan-card is-top1"
          :class="{ 'is-active': selectedPlan?.candidateId === primaryPlan.candidateId }"
          role="button"
          tabindex="0"
          :aria-pressed="String(selectedPlan?.candidateId === primaryPlan.candidateId)"
          @click="optimizerStore.selectCandidate(primaryPlan.candidateId)"
          @keydown.enter.prevent="optimizerStore.selectCandidate(primaryPlan.candidateId)"
          @keydown.space.prevent="optimizerStore.selectCandidate(primaryPlan.candidateId)"
        >
          <div class="route-card-header">
            <div class="route-badges">
              <span class="rank-pill is-gold">最优 #1</span>
              <span v-if="primaryPlan.summaryTag" class="summary-tag">
                {{ cleanCraftDisplayText(primaryPlan.summaryTag) }}
              </span>
              <span
                v-if="primaryPlan.isBaseMarketEmpty"
                class="delta-pill is-warn"
                data-testid="plan-base-empty-pill"
              >
                市集暂无底材·估价
              </span>
              <span v-else class="delta-pill is-best">最低期望路线</span>
              <el-tooltip
                v-if="!primaryPlan.isBaseMarketEmpty && primaryPlan.baseMarketWarning"
                :content="primaryPlan.baseMarketWarning"
                placement="top"
                :show-after="120"
              >
                <span class="delta-pill is-warn" data-testid="plan-base-warn-pill">底材估价</span>
              </el-tooltip>
              <el-tooltip
                v-if="primaryPlan.valueMode && primaryPlan.itemLevelBracket"
                :content="formatValueModePlanTooltip(primaryPlan)"
                placement="top"
                :show-after="120"
              >
                <span class="summary-tag" data-testid="plan-ilvl-badge">
                  {{ formatValueModeBracketLabel(primaryPlan.itemLevelBracket, primaryPlan.recommendedItemLevel) }}
                </span>
              </el-tooltip>
              <span class="variant-chip">
                起手：{{ formatStartingVariantLabel(primaryPlan.startingVariant) }}
              </span>
              <el-tooltip
                v-for="(unc, uIdx) in (primaryPlan.modelUncertainties || [])"
                :key="`p1-unc-${uIdx}`"
                placement="top"
                :content="`${unc.sourceLabel ? `来源：${unc.sourceLabel}。` : ''}${unc.note}`"
                effect="dark"
              >
                <span class="uncertainty-pill" data-testid="plan-uncertainty-pill">
                  {{ unc.badgeLabel || '社区实测近似' }} ⓘ
                </span>
              </el-tooltip>
            </div>

            <div class="route-metrics">
              <div class="route-metric-main">
                <small>期望总成本</small>
                <strong class="route-expected">{{ formatPrimaryPrice(primaryPlan.expectedChaos, dcRate) }}</strong>
                <span class="route-chaos-sub">{{ formatChaosAmount(primaryPlan.expectedChaos) }}</span>
              </div>
              <div class="route-metric-sub">
                <span>P50 {{ formatPrimaryPrice(primaryPlan.p50Chaos ?? primaryPlan.expectedChaos, dcRate) }}</span>
                <span>P90 {{ formatPrimaryPrice(primaryPlan.p90Chaos ?? primaryPlan.expectedChaos, dcRate) }}</span>
              </div>
              <span class="inspect-status-pill" :class="{ 'is-current': selectedPlan?.candidateId === primaryPlan.candidateId }">
                {{ selectedPlan?.candidateId === primaryPlan.candidateId ? '下方展示此详单' : '点击查看此详单' }}
              </span>
            </div>
          </div>

          <!-- Clean Step-by-Step Ordered Rows -->
          <ol class="route-steps-list" aria-label="最优路线分步概览">
            <li
              v-for="step in derivePlanStepSummaryRows(primaryPlan)"
              :key="step.key"
              class="route-step-row"
            >
              <span class="step-idx-badge">{{ step.stepNumber }}</span>
              <div class="step-main-text">
                <span v-if="step.phaseLabel" class="step-phase-tag">{{ step.phaseLabel }}</span>
                <strong class="step-action-label">{{ step.actionLabel }}</strong>
              </div>
              <div class="step-right-pills">
                <span v-if="step.hitProbability !== null && !step.isDeterministic" class="step-prob-pill">
                  命中 {{ formatStageHitRate(step.hitProbability) }}
                  <template v-if="step.expectedAttempts"> · 约 {{ formatExpectedTries(step.expectedAttempts) }}</template>
                </span>
                <span v-else-if="step.expectedChaos !== null" class="step-prob-pill is-det">
                  确定性步骤
                </span>
                <span v-if="step.expectedChaos !== null" class="step-cost-pill">
                  {{ formatPrimaryPrice(step.expectedChaos, dcRate) }}
                </span>
              </div>
            </li>
          </ol>

          <div v-if="primaryPlan.recombinatorFee" class="recomb-fee-strip" data-testid="recomb-fee-strip">
            <span class="recomb-fee-tag">君锋镇重铸台 · {{ primaryPlan.recombinatorFee.modelLabel || '3.30 社区实测模型' }}</span>
            <span>{{ primaryPlan.recombinatorFee.note }}</span>
            <template v-if="primaryPlan.recombinatorFee.baseHint">
              <span class="recomb-base-sep">·</span>
              <span class="recomb-base-hint" data-testid="recomb-base-hint">{{ primaryPlan.recombinatorFee.baseHint }}</span>
              <el-button
                v-if="primaryPlan.recombinatorFee.isBaseFallback"
                size="small"
                link
                type="primary"
                class="recomb-base-price-btn"
                @click.stop="emit('open-price-drawer')"
              >
                设置实价
              </el-button>
            </template>
          </div>

          <div
            v-if="primaryPlan.operationalFriction?.summary"
            class="friction-hint-strip"
            data-testid="plan-friction-hint"
          >
            <span class="friction-hint-tag">操作量提示</span>
            <span class="friction-hint-text">{{ primaryPlan.operationalFriction.summary }}</span>
          </div>
        </section>

        <!-- Default-Collapsed Alternative Routes (#2..#N) -->
        <div v-if="alternativePlans.length" class="alternatives-wrapper">
          <div class="alternatives-toggle-bar">
            <div class="alternatives-summary">
              <strong class="alt-bar-title">备选路线（共 {{ alternativePlans.length }} 条）</strong>
              <span v-if="alternativesDeltaRangeText" class="alt-bar-range">
                期望成本较最优 {{ alternativesDeltaRangeText }}
              </span>
              <span v-if="selectedAlternativeRank" class="alt-selected-indicator">
                当前正查看：备选 #{{ selectedAlternativeRank }}
              </span>
            </div>

            <el-button
              size="small"
              plain
              class="alternatives-toggle-btn"
              :aria-expanded="String(alternativesExpanded)"
              @click="toggleAlternatives"
            >
              {{ alternativesExpanded ? '收起备选路线 ▴' : `展开备选路线 (${alternativePlans.length}) ▾` }}
            </el-button>
          </div>

          <div v-if="alternativesExpanded" class="alternatives-vertical-list">
            <section
              v-for="(altPlan, aIdx) in alternativePlans"
              :key="altPlan.candidateId || aIdx"
              class="route-plan-card is-alternative"
              :class="{ 'is-active': selectedPlan?.candidateId === altPlan.candidateId }"
              role="button"
              tabindex="0"
              :aria-pressed="String(selectedPlan?.candidateId === altPlan.candidateId)"
              @click="optimizerStore.selectCandidate(altPlan.candidateId)"
              @keydown.enter.prevent="optimizerStore.selectCandidate(altPlan.candidateId)"
              @keydown.space.prevent="optimizerStore.selectCandidate(altPlan.candidateId)"
            >
              <div class="route-card-header">
                <div class="route-badges">
                  <span class="rank-pill">备选 #{{ altPlan.rank || (aIdx + 2) }}</span>
                  <span v-if="altPlan.summaryTag" class="summary-tag">
                    {{ cleanCraftDisplayText(altPlan.summaryTag) }}
                  </span>
                  <span class="delta-pill">{{ formatDeltaVsTop1(altPlan) }}</span>
                  <span
                    v-if="altPlan.isBaseMarketEmpty"
                    class="delta-pill is-warn"
                    data-testid="alt-base-empty-pill"
                  >
                    市集暂无底材·估价
                  </span>
                  <el-tooltip
                    v-else-if="altPlan.baseMarketWarning"
                    :content="altPlan.baseMarketWarning"
                    placement="top"
                    :show-after="120"
                  >
                    <span class="delta-pill is-warn">底材估价</span>
                  </el-tooltip>
                  <el-tooltip
                    v-for="(unc, uIdx) in (altPlan.modelUncertainties || [])"
                    :key="`alt-unc-${aIdx}-${uIdx}`"
                    placement="top"
                    :content="`${unc.sourceLabel ? `来源：${unc.sourceLabel}。` : ''}${unc.note}`"
                    effect="dark"
                  >
                    <span class="uncertainty-pill" data-testid="alt-uncertainty-pill">
                      {{ unc.badgeLabel || '社区实测近似' }} ⓘ
                    </span>
                  </el-tooltip>
                  <el-tooltip
                    v-if="altPlan.valueMode && altPlan.itemLevelBracket"
                    :content="formatValueModePlanTooltip(altPlan)"
                    placement="top"
                    :show-after="120"
                  >
                    <span class="summary-tag">
                      {{ formatValueModeBracketLabel(altPlan.itemLevelBracket, altPlan.recommendedItemLevel) }}
                    </span>
                  </el-tooltip>
                  <span class="variant-chip">
                    起手：{{ formatStartingVariantLabel(altPlan.startingVariant) }}
                  </span>
                </div>

                <div class="route-metrics">
                  <div class="route-metric-main">
                    <small>期望</small>
                    <strong class="route-expected">{{ formatPrimaryPrice(altPlan.expectedChaos, dcRate) }}</strong>
                    <span class="route-chaos-sub">{{ formatChaosAmount(altPlan.expectedChaos) }}</span>
                  </div>
                  <div class="route-metric-sub">
                    <span>P90 {{ formatPrimaryPrice(altPlan.p90Chaos ?? altPlan.expectedChaos, dcRate) }}</span>
                  </div>
                  <span class="inspect-status-pill" :class="{ 'is-current': selectedPlan?.candidateId === altPlan.candidateId }">
                    {{ selectedPlan?.candidateId === altPlan.candidateId ? '下方展示此详单' : '点击查看此详单' }}
                  </span>
                </div>
              </div>

              <ol class="route-steps-list is-compact" :aria-label="`备选路线 ${altPlan.rank || (aIdx + 2)} 分步概览`">
                <li
                  v-for="step in derivePlanStepSummaryRows(altPlan)"
                  :key="step.key"
                  class="route-step-row"
                >
                  <span class="step-idx-badge">{{ step.stepNumber }}</span>
                  <div class="step-main-text">
                    <span v-if="step.phaseLabel" class="step-phase-tag">{{ step.phaseLabel }}</span>
                    <strong class="step-action-label">{{ step.actionLabel }}</strong>
                  </div>
                  <div class="step-right-pills">
                    <span v-if="step.hitProbability !== null && !step.isDeterministic" class="step-prob-pill">
                      命中 {{ formatStageHitRate(step.hitProbability) }}
                      <template v-if="step.expectedAttempts"> · 约 {{ formatExpectedTries(step.expectedAttempts) }}</template>
                    </span>
                    <span v-if="step.expectedChaos !== null" class="step-cost-pill">
                      {{ formatPrimaryPrice(step.expectedChaos, dcRate) }}
                    </span>
                  </div>
                </li>
              </ol>

              <div v-if="altPlan.recombinatorFee" class="recomb-fee-strip">
                <span class="recomb-fee-tag">君锋镇重铸台</span>
                <span>{{ altPlan.recombinatorFee.note }}</span>
                <template v-if="altPlan.recombinatorFee.baseHint">
                  <span class="recomb-base-sep">·</span>
                  <span class="recomb-base-hint">{{ altPlan.recombinatorFee.baseHint }}</span>
                  <el-button
                    v-if="altPlan.recombinatorFee.isBaseFallback"
                    size="small"
                    link
                    type="primary"
                    class="recomb-base-price-btn"
                    @click.stop="emit('open-price-drawer')"
                  >
                    设置实价
                  </el-button>
                </template>
              </div>

              <div
                v-if="altPlan.operationalFriction?.summary"
                class="friction-hint-strip"
                data-testid="alt-plan-friction-hint"
              >
                <span class="friction-hint-tag">操作量提示</span>
                <span class="friction-hint-text">{{ altPlan.operationalFriction.summary }}</span>
              </div>
            </section>
          </div>
        </div>
      </div>

      <!-- Selected Plan Read-Only Detail Panel -->
      <div v-if="selectedPlan" class="selected-plan-body">
        <!-- Plan Overview Strip -->
        <div class="plan-overview-strip">
          <div class="overview-item">
            <small>当前详单路线</small>
            <b>
              {{ (selectedPlan.rank || 1) === 1 ? '最优 #1' : `备选 #${selectedPlan.rank}` }}
              <template v-if="selectedPlan.summaryTag"> · {{ cleanCraftDisplayText(selectedPlan.summaryTag) }}</template>
            </b>
          </div>
          <div class="overview-item">
            <small>推荐起手胚子</small>
            <b>{{ formatStartingVariantLabel(selectedPlan.startingVariant) }}</b>
          </div>
          <div class="overview-item">
            <small>期望总成本（含底材）</small>
            <b class="is-accent">{{ formatCurrencyDual(selectedPlan.expectedChaos, dcRate) }}</b>
          </div>
          <div class="overview-item">
            <small>P50 中位 / P90 黑脸</small>
            <b>
              {{ formatPrimaryPrice(selectedPlan.p50Chaos ?? selectedPlan.expectedChaos, dcRate) }}
              /
              {{ formatPrimaryPrice(selectedPlan.p90Chaos ?? selectedPlan.expectedChaos, dcRate) }}
            </b>
          </div>
          <div v-if="confidenceText" class="overview-item">
            <small>{{ isExactAnalytical ? '求解精度' : '95% 置信区间' }}</small>
            <b>{{ confidenceText }}</b>
          </div>
        </div>

        <el-alert
          v-if="selectedPlan.reliable === false"
          title="该路线单阶段命中率极低或方差较大，P90 黑脸实际消耗可能显著高于期望均价，请预留充足预算。"
          type="warning"
          show-icon
          :closable="false"
        />

        <el-alert
          v-if="selectedPlan.valueMode && selectedPlan.baseMarketWarning"
          :title="selectedPlan.baseMarketWarning"
          type="warning"
          show-icon
          :closable="false"
          data-testid="value-mode-base-warning"
        />

        <!-- Value Mode: Recommended Item Level & Per-Target Possible Tier Ranges -->
        <section
          v-if="selectedPlan.valueMode && selectedPlan.targetTierRanges?.length"
          class="value-mode-ranges-box"
          data-testid="value-mode-tier-ranges"
        >
          <div class="value-mode-ranges-head">
            <div class="value-mode-head-left">
              <strong class="value-mode-box-title">性价比模式 · 目标词缀可出 T 级区间</strong>
              <span class="summary-tag">
                底材 {{ formatValueModeBracketLabel(selectedPlan.itemLevelBracket, selectedPlan.recommendedItemLevel) }}<template v-if="selectedPlan.itemLevelBracket && !selectedPlan.itemLevelBracket.isOriginal">（勿高于 {{ selectedPlan.itemLevelBracket.max }}）</template>
              </span>
              <span
                v-if="valueModeStatusBadge"
                class="value-mode-status-pill"
                :class="`is-${valueModeStatusBadge.tone}`"
                data-testid="value-mode-status-pill"
              >
                {{ valueModeStatusBadge.text }}
              </span>
            </div>
            <el-tooltip
              v-if="breakpointComparisonLines.length"
              placement="top-end"
              :show-after="120"
            >
              <template #content>
                <div class="value-mode-tooltip-list">
                  <div class="value-mode-tooltip-title">各物等断点同台比价</div>
                  <div
                    v-for="(line, bIdx) in breakpointComparisonLines"
                    :key="bIdx"
                    class="value-mode-tooltip-item"
                  >
                    {{ line }}
                  </div>
                </div>
              </template>
              <span class="value-mode-compare-trigger" tabindex="0">断点比价 ?</span>
            </el-tooltip>
          </div>

          <div
            v-if="valueModeSummary?.emptyCheaperHint && !selectedPlan.isBaseMarketEmpty"
            class="value-mode-empty-hint"
            data-testid="value-mode-empty-hint"
          >
            {{ valueModeSummary.emptyCheaperHint }}
          </div>

          <div class="tier-range-grid">
            <el-tooltip
              v-for="(item, tIdx) in selectedPlan.targetTierRanges"
              :key="item.id || tIdx"
              :content="item.detailNote || item.tierRangeLabel"
              placement="top"
              :show-after="140"
              :disabled="!item.detailNote"
            >
              <div class="tier-range-item" data-testid="target-tier-range-item">
                <span class="tier-range-side">{{ item.sideLabel }}</span>
                <span class="tier-range-name">{{ cleanCraftDisplayText(item.name) }}</span>
                <span v-if="item.poolLabel" class="tier-range-pool">{{ item.poolLabel }}</span>
                <strong class="tier-range-val">{{ item.tierRangeLabel }}</strong>
              </div>
            </el-tooltip>
          </div>
        </section>

        <!-- Plan-level Match Pool Dynamic-OR Summary / Fossil Skip Notice (shown only when present) -->
        <div v-if="planPoolSummaryText" class="callout-box is-pool-target" data-testid="plan-pool-summary">
          <span class="callout-tag is-neutral">动态 OR 达标</span>
          <span>{{ planPoolSummaryText }}</span>
        </div>
        <div
          v-if="planOnlySkipNotice"
          class="callout-box is-pool-skip"
          data-testid="plan-pool-skip-notice"
        >
          <span class="callout-tag is-neutral">化石取舍</span>
          <span>{{ planOnlySkipNotice }}</span>
        </div>

        <!-- Multi-Stage Detailed Step Tree -->
        <section class="stages-section">
          <div class="section-subhead">
            <b>分阶段制作步骤详单（共 {{ selectedPlan.stages?.length || 0 }} 阶段）</b>
            <small>严格基于 POE1 3.30.0 元工艺与权重池规则推导</small>
          </div>

          <ol class="stage-timeline">
            <li
              v-for="(stage, sIdx) in (selectedPlan.stages || [])"
              :key="stage.stageId || sIdx"
              class="stage-node"
            >
              <div class="stage-rail">
                <span class="stage-num">{{ stage.stageIndex ?? (sIdx + 1) }}</span>
                <span v-if="sIdx < (selectedPlan.stages.length - 1)" class="stage-connector" />
              </div>

              <div class="stage-card">
                <div class="stage-card-head">
                  <div class="stage-head-left">
                    <strong class="stage-title">{{ cleanCraftDisplayText(stage.title || `阶段 ${sIdx + 1}`) }}</strong>
                    <span v-if="stage.methodLabel" class="method-pill">
                      {{ cleanCraftDisplayText(stage.methodLabel) }}
                    </span>
                    <el-tooltip
                      v-if="stage.modelUncertainty"
                      placement="top"
                      :content="`${stage.modelUncertainty.sourceLabel ? `来源：${stage.modelUncertainty.sourceLabel}。` : ''}${stage.modelUncertainty.note}`"
                      effect="dark"
                    >
                      <span class="uncertainty-pill" data-testid="stage-uncertainty-pill">
                        {{ stage.modelUncertainty.badgeLabel || '社区实测近似' }} ⓘ
                      </span>
                    </el-tooltip>
                  </div>
                  <div class="stage-head-right">
                    <strong class="stage-cost">{{ formatCurrencyDual(stage.expectedChaos, dcRate) }}</strong>
                    <small v-if="stageCostShare(stage) !== null" class="stage-share">
                      占总期望 {{ stageCostShare(stage) }}%
                    </small>
                  </div>
                </div>

                <div v-if="stage.actionSummary" class="stage-action-summary-wrap">
                  <template v-if="parseStageText(stage.actionSummary).steps.length">
                    <p v-if="parseStageText(stage.actionSummary).lead" class="stage-action-summary stage-action-lead">
                      {{ parseStageText(stage.actionSummary).lead }}
                    </p>
                    <ul class="stage-substeps-list" data-testid="stage-action-steps">
                      <li
                        v-for="(sub, subIdx) in parseStageText(stage.actionSummary).steps"
                        :key="subIdx"
                        class="stage-substep-item"
                      >
                        <span v-if="sub.marker" class="substep-marker">{{ sub.marker }}</span>
                        <span class="substep-text">{{ sub.text }}</span>
                      </li>
                    </ul>
                  </template>
                  <p v-else class="stage-action-summary">
                    {{ parseStageText(stage.actionSummary).plain }}
                  </p>
                </div>

                <!-- Per-attempt material badges OR Adaptive MDP expected resource overview (P2-2) -->
                <div v-if="stage.isAdaptivePolicy && stage.stageResources?.length" class="attempt-costs-row">
                  <small class="attempt-label">阶段组合策略期望耗材：</small>
                  <span
                    v-for="(cost, cIdx) in stage.stageResources"
                    :key="`${cost.resourceId}:${cIdx}`"
                    class="attempt-cost-chip"
                  >
                    <img :src="resolveResourceIcon(cost.resourceId)" alt="" class="res-icon" />
                    <span>{{ formatExpectedQuantity(cost.amount) }}× {{ cleanCraftDisplayText(cost.resourceName || cost.resourceId) }}</span>
                  </span>
                </div>
                <div v-else-if="stage.costsPerAttempt?.length" class="attempt-costs-row">
                  <small class="attempt-label">单次操作消耗：</small>
                  <span
                    v-for="(cost, cIdx) in stage.costsPerAttempt"
                    :key="`${cost.resourceId}:${cIdx}`"
                    class="attempt-cost-chip"
                  >
                    <img :src="resolveResourceIcon(cost.resourceId)" alt="" class="res-icon" />
                    <span>{{ formatExpectedQuantity(cost.amount) }}× {{ cleanCraftDisplayText(cost.resourceName || cost.resourceId) }}</span>
                  </span>
                </div>

                <div v-if="stage.recombinatorFee" class="callout-box is-recomb-fee">
                  <span class="callout-tag">重铸台金币与粉尘</span>
                  <span>{{ stage.recombinatorFee.note }}</span>
                </div>

                <!-- Blocking tip callout -->
                <div v-if="formatStageBlockingTip(stage)" class="callout-box is-blocking">
                  <span class="callout-tag">前置阻塞技巧</span>
                  <span>{{ formatStageBlockingTip(stage) }}</span>
                </div>

                <!-- Match-Pool Fossil Skip Neutral Callout -->
                <div
                  v-if="formatStagePoolSkipNotice(stage)"
                  class="callout-box is-pool-skip"
                  data-testid="stage-pool-skip-notice"
                >
                  <span class="callout-tag is-neutral">化石取舍</span>
                  <span>{{ formatStagePoolSkipNotice(stage) }}</span>
                </div>

                <!-- Match-Pool Dynamic Bench Candidate List -->
                <div
                  v-if="formatStageDynamicBenchText(stage)"
                  class="callout-box is-dynamic-bench"
                  data-testid="stage-dynamic-bench-notice"
                >
                  <span class="callout-tag is-neutral">动态工艺补位</span>
                  <span>{{ formatStageDynamicBenchText(stage) }}</span>
                </div>

                <!-- Stage Metrics Bar -->
                <div class="stage-metrics-bar">
                  <span>单步命中率：<b>{{ formatStageHitRate(stage.hitProbability) }}</b></span>
                  <span>期望尝试次数：<b>{{ formatExpectedTries(stage.expectedAttempts) }}</b></span>
                  <span v-if="stage.p50Chaos != null">阶段 P50：<b>{{ formatPrimaryPrice(stage.p50Chaos, dcRate) }}</b></span>
                  <span v-if="stage.p90Chaos != null">阶段 P90：<b>{{ formatPrimaryPrice(stage.p90Chaos, dcRate) }}</b></span>
                </div>

                <!-- Success Condition & Failure Fallback -->
                <div v-if="stage.successCondition || stage.failureFallback" class="stage-flow-notes">
                  <div v-if="stage.successCondition" class="flow-line is-success">
                    <span class="flow-icon">✓</span>
                    <div class="flow-body">
                      <template v-if="parseStageText(stage.successCondition).steps.length">
                        <div class="flow-head-line">
                          <b>达标推进：</b>
                          <span v-if="parseStageText(stage.successCondition).lead">{{ parseStageText(stage.successCondition).lead }}</span>
                        </div>
                        <ul class="flow-substeps-list" data-testid="stage-success-steps">
                          <li
                            v-for="(sub, subIdx) in parseStageText(stage.successCondition).steps"
                            :key="subIdx"
                            class="stage-substep-item"
                          >
                            <span v-if="sub.marker" class="substep-marker">{{ sub.marker }}</span>
                            <span class="substep-text">{{ sub.text }}</span>
                          </li>
                        </ul>
                      </template>
                      <span v-else><b>达标推进：</b>{{ parseStageText(stage.successCondition).plain }}</span>
                    </div>
                  </div>
                  <div v-if="stage.failureFallback" class="flow-line is-fallback">
                    <span class="flow-icon">↩</span>
                    <div class="flow-body">
                      <template v-if="parseStageText(stage.failureFallback).steps.length">
                        <div class="flow-head-line">
                          <b>失败回退：</b>
                          <span v-if="parseStageText(stage.failureFallback).lead">{{ parseStageText(stage.failureFallback).lead }}</span>
                        </div>
                        <ul class="flow-substeps-list" data-testid="stage-fallback-steps">
                          <li
                            v-for="(sub, subIdx) in parseStageText(stage.failureFallback).steps"
                            :key="subIdx"
                            class="stage-substep-item"
                          >
                            <span v-if="sub.marker" class="substep-marker">{{ sub.marker }}</span>
                            <span class="substep-text">{{ sub.text }}</span>
                          </li>
                        </ul>
                      </template>
                      <span v-else><b>失败回退：</b>{{ parseStageText(stage.failureFallback).plain }}</span>
                    </div>
                  </div>
                </div>
              </div>
            </li>
          </ol>
        </section>

        <!-- Break-Even Threshold Notes -->
        <section v-if="selectedPlan.breakEvenNotes?.length" class="breakeven-section">
          <div class="section-subhead">
            <b>底材与起手路线盈亏平衡临界价</b>
            <small>当市集现成胚子低于临界价时优先直购胚子，高于临界价时改用自敲或白底路线</small>
          </div>
          <div class="breakeven-grid">
            <div
              v-for="(note, nIdx) in selectedPlan.breakEvenNotes"
              :key="nIdx"
              class="breakeven-card"
            >
              <div class="breakeven-card-top">
                <strong>{{ cleanCraftDisplayText(note.label) }}</strong>
                <span class="breakeven-threshold">
                  临界价 ≤ {{ formatCurrencyDual(note.thresholdChaos, dcRate) }}
                </span>
              </div>
              <p v-if="note.explanation" class="breakeven-desc">{{ cleanCraftDisplayText(note.explanation) }}</p>
            </div>
          </div>
        </section>

        <!-- Material Shopping List -->
        <section v-if="selectedPlan.shoppingList?.length" class="shopping-section">
          <div class="section-subhead">
            <b>期望耗材与底材采购清单（共 {{ selectedPlan.shoppingList.length }} 项）</b>
            <small>期望消耗数量按大数均值折算，实际备货建议参考 P90 预算上浮</small>
          </div>

          <div class="shopping-table-wrap">
            <table class="shopping-native-table">
              <thead>
                <tr>
                  <th class="col-name">耗材 / 底材</th>
                  <th class="col-num">期望用量</th>
                  <th class="col-num">单价</th>
                  <th class="col-num">期望小计</th>
                  <th class="col-src">价格来源</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(row, rIdx) in selectedPlan.shoppingList"
                  :key="`${row.resourceId}:${rIdx}`"
                >
                  <td class="col-name">
                    <div class="shopping-res-cell">
                      <img :src="resolveResourceIcon(row.resourceId)" alt="" class="res-icon" />
                      <span class="res-name">{{ cleanCraftDisplayText(row.resourceName || row.resourceId) }}</span>
                    </div>
                  </td>
                  <td class="col-num">
                    <span class="num-cell">{{ formatExpectedQuantity(row.expectedAmount) }}</span>
                  </td>
                  <td class="col-num">
                    <span class="num-cell">{{ formatChaosAmount(row.unitChaos) }}</span>
                  </td>
                  <td class="col-num">
                    <strong class="num-cell subtotal-text">{{ formatCurrencyDual(row.subtotalChaos, dcRate) }}</strong>
                  </td>
                  <td class="col-src">
                    <el-tag
                      size="small"
                      :type="isOverrideSource(row.priceSource) ? 'warning' : 'info'"
                    >
                      {{ priceSourceLabel(row.priceSource) }}
                    </el-tag>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- Scope & Data Version Footer -->
        <footer class="scope-footer">
          <div class="scope-meta-row">
            <span>规则基线：<b>POE1 {{ planResult?.datasetVersion || '3.30.0' }} (S31)</b></span>
            <span>汇率基准：<b>1 神圣石 ≈ {{ Math.round(dcRate) }} 混沌石</b></span>
            <span v-if="planResult?.priceTime && planResult.priceTime !== 'unknown'">
              行情时间：{{ formatDate(planResult.priceTime) }}
            </span>
          </div>
          <p v-if="selectedPlan.scopeNotice" class="scope-notice">{{ selectedPlan.scopeNotice }}</p>
          <p v-if="unpricedLabels.length" class="unpriced-warn">
            注意：部分候选路线因缺少以下耗材行情未纳入排序（可在左侧「行情与覆盖」手填单价后重算）：{{ unpricedLabels.slice(0, 6).join('、') }}
          </p>
        </footer>
      </div>
    </template>

    <div v-else-if="optimizerStore.planRunning" class="paths-skeleton">
      <el-skeleton :rows="6" animated />
    </div>

    <div v-else-if="optimizerStore.planStatus === 'error'" class="paths-diagnostic-empty is-error">
      <strong class="diagnostic-title">无法生成可行做装路径</strong>
      <p class="diagnostic-desc">
        请按上方报错提示调整物品等级、目标词缀 T 级门槛或起手变体锁定设置后，点击左侧重新试算。
      </p>
    </div>

    <div v-else-if="optimizerStore.planStatus === 'unpriced'" class="paths-diagnostic-empty is-warning">
      <strong class="diagnostic-title">缺少关键耗材行情，暂无法排序最优路线</strong>
      <p class="diagnostic-desc">
        当前所有候选做装路径均因以下耗材缺少有效单价而无法计费，请先刷新耗材行情或手动补充单价覆盖后重算：
      </p>
      <div class="missing-price-chips">
        <span
          v-for="label in unpricedLabels.slice(0, 12)"
          :key="label"
          class="missing-price-chip"
        >
          {{ label }}
        </span>
      </div>
      <div class="diagnostic-actions">
        <el-button size="small" type="primary" plain @click="emit('open-price-drawer')">
          打开行情与覆盖手填单价
        </el-button>
        <el-button
          size="small"
          plain
          :loading="optimizerStore.pricesLoading"
          @click="handleRefreshPricesAndRerun"
        >
          刷新耗材行情并重算
        </el-button>
      </div>
    </div>

    <div v-else-if="optimizerStore.planStatus === 'empty'" class="paths-diagnostic-empty is-warning">
      <strong class="diagnostic-title">当前目标词缀组合暂无可行做装路线</strong>
      <p class="diagnostic-desc">
        系统已完成本轮求解（已评估 {{ planResult?.candidatesEvaluated ?? 0 }} 条候选策略），但当前词缀门槛、物品等级或起手变体约束下未产出达标路径。建议切换为「自动寻优最佳破裂/起手变体」、适度放宽部分词缀最低 T 级或取消勾选非核心词缀后重试。
      </p>
    </div>

    <el-empty
      v-else
      description="在左侧粘贴成品装备文本或手动配置目标词缀，点击「开始试算最优路径」生成 3.30.0 分阶段最优方案"
      :image-size="68"
    />
  </el-card>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useCraftOptimizerStore } from '../craftOptimizerStore.js'
import { getCurrencyIcon, materialIconSrc } from '../currencyIcons.js'
import {
  cleanCraftDisplayText,
  derivePlanStepSummaryRows,
  formatChaosAmount,
  formatCurrencyDual,
  formatDate,
  formatExpectedQuantity,
  formatExpectedTries,
  formatPrimaryPrice,
  formatStageHitRate,
  formatStartingVariantLabel,
  formatValueModeBracketLabel,
  priceSourceLabel,
  splitStageStepLines
} from './craftLabels.js'

function parseStageText(rawText) {
  return splitStageStepLines(rawText)
}

const props = defineProps({
  defaultAlternativesExpanded: { type: Boolean, default: false }
})

const emit = defineEmits(['open-price-drawer'])

const optimizerStore = useCraftOptimizerStore()
const alternativesExpanded = ref(Boolean(props.defaultAlternativesExpanded))

function toggleAlternatives() {
  alternativesExpanded.value = !alternativesExpanded.value
}

const statusBadge = computed(() => {
  const status = optimizerStore.planStatus
  if (status === 'running') {
    return { type: 'warning', label: '精算收敛中' }
  }
  if (status === 'ready') {
    return {
      type: 'success',
      label: optimizerStore.planPhase === 'refined' ? '精算已收敛' : '快速估算'
    }
  }
  if (status === 'error') {
    return { type: 'danger', label: '试算受阻' }
  }
  if (status === 'unpriced') {
    return { type: 'warning', label: '耗材行情缺失' }
  }
  if (status === 'empty') {
    return { type: 'warning', label: '暂无可行路线' }
  }
  return null
})

function handleSwitchToAutoVariant() {
  optimizerStore.setVariantMode('auto')
  if (optimizerStore.canStartOptimization) {
    Promise.resolve(optimizerStore.startPlanCalculation()).catch(() => {
      // Error captured in optimizerStore.planError
    })
  }
}

async function handleRefreshPricesAndRerun() {
  try {
    await optimizerStore.refreshPrices(true)
    if (optimizerStore.canStartOptimization) {
      await optimizerStore.startPlanCalculation()
    }
  } catch {
    // Error captured in optimizerStore.priceError
  }
}

const planResult = computed(() => optimizerStore.planResult)
const plans = computed(() => optimizerStore.plans)
const primaryPlan = computed(() => plans.value[0] || null)
const alternativePlans = computed(() => plans.value.slice(1))
const selectedPlan = computed(() => optimizerStore.selectedPlan)
const dcRate = computed(() => optimizerStore.dcRate)

// Reset alternatives to default collapsed state whenever a brand-new plan task starts
watch(() => optimizerStore.activeTaskId, (nextTaskId, prevTaskId) => {
  if (nextTaskId && nextTaskId !== prevTaskId) {
    alternativesExpanded.value = false
  }
})

const selectedAlternativeRank = computed(() => {
  if (!selectedPlan.value || !primaryPlan.value) return null
  if (selectedPlan.value.candidateId === primaryPlan.value.candidateId) return null
  const idx = alternativePlans.value.findIndex((p) => p.candidateId === selectedPlan.value.candidateId)
  if (idx < 0) return null
  return alternativePlans.value[idx].rank || (idx + 2)
})

const alternativesDeltaRangeText = computed(() => {
  if (!alternativePlans.value.length || !primaryPlan.value) return ''
  const firstDelta = formatDeltaVsTop1(alternativePlans.value[0])
  if (alternativePlans.value.length === 1) return firstDelta
  const lastDelta = formatDeltaVsTop1(alternativePlans.value[alternativePlans.value.length - 1])
  return firstDelta === lastDelta ? firstDelta : `${firstDelta} ~ ${lastDelta}`
})

const unpricedLabels = computed(() => optimizerStore.planMissingPriceLabels)

function formatPoolSummaryObject(poolSummary) {
  if (!poolSummary || typeof poolSummary !== 'object') return ''
  const parts = []
  const reqRaw = Array.isArray(poolSummary.requiredLabels)
    ? poolSummary.requiredLabels
    : (Array.isArray(poolSummary.required) ? poolSummary.required : [])
  const req = reqRaw.filter(Boolean)
  if (req.length) {
    parts.push(`必选【${req.map((s) => cleanCraftDisplayText(s)).join(' + ')}】`)
  }
  const pools = Array.isArray(poolSummary.pools) ? poolSummary.pools : []
  for (const p of pools) {
    const itemsRaw = Array.isArray(p?.candidateLabels)
      ? p.candidateLabels
      : (Array.isArray(p?.items) ? p.items : [])
    const items = itemsRaw.filter(Boolean)
    const minK = Number(p?.optionalMinCount ?? p?.minCount) || 0
    if (!items.length || !(minK > 0)) continue
    const label = cleanCraftDisplayText(p.label || (p.side === 'suffix' ? '后缀池' : '前缀池'))
    parts.push(`${label}【${items.length} 选 ${minK} 任中即停：${items.map((x) => cleanCraftDisplayText(x)).join(' / ')}】`)
  }
  return parts.join(' + ')
}

function formatStageBlockingTip(stage) {
  const tip = cleanCraftDisplayText(stage?.blockingTip || '')
  if (!tip) return ''
  const skipNotice = formatStagePoolSkipNotice(stage)
  if (skipNotice && tip === skipNotice) return ''
  return tip
}

function formatStagePoolSkipNotice(stage) {
  if (!stage) return ''
  if (stage.poolSkipNotice) return cleanCraftDisplayText(stage.poolSkipNotice)
  if (Array.isArray(stage.skippedPoolModLabels) && stage.skippedPoolModLabels.length) {
    const labels = stage.skippedPoolModLabels.map((s) => cleanCraftDisplayText(s)).filter(Boolean)
    if (labels.length) {
      return `本方案跳过池内【${labels.join('、')}】，专攻其余高协同池词`
    }
  }
  return ''
}

function formatStageDynamicBenchText(stage) {
  const cands = Array.isArray(stage?.dynamicBenchCandidates) ? stage.dynamicBenchCandidates.filter(Boolean) : []
  if (!cands.length) return ''
  const labels = cands.map((c) => (
    typeof c === 'string'
      ? cleanCraftDisplayText(c)
      : cleanCraftDisplayText(c.label || c.text || c.name || '')
  )).filter(Boolean)
  if (!labels.length) return ''
  return `缺 1 池词时自动按最低成本补齐：${labels.join(' / ')}`
}

const planPoolSummaryText = computed(() => {
  const ps = selectedPlan.value?.poolSummary || planResult.value?.poolSummary
  if (!ps || !Array.isArray(ps.pools) || !ps.pools.length) return ''
  return formatPoolSummaryObject(ps)
})

const valueModeSummary = computed(() => planResult.value?.valueModeSummary || null)

const valueModeStatusBadge = computed(() => {
  const plan = selectedPlan.value
  const summary = valueModeSummary.value
  if (!plan?.valueMode || !summary) return null
  if (plan.itemLevelBracket?.isOriginal) {
    return {
      text: summary.isLoweredItemLevel ? '原物等对照方案' : '原物等即最优',
      tone: 'neutral'
    }
  }
  const origChaos = Number(summary.originalBestChaos)
  const curChaos = Number(plan.expectedChaos)
  if (origChaos > 0 && curChaos > 0 && origChaos > curChaos) {
    const saved = origChaos - curChaos
    const pct = ((saved / origChaos) * 100).toFixed(1).replace(/\.0$/, '')
    return {
      text: `较原 iLvl ${summary.originalItemLevel} 省 ${formatPrimaryPrice(saved, dcRate.value)}（${pct}%）`,
      tone: 'success'
    }
  }
  return null
})

const breakpointComparisonLines = computed(() => {
  const list = Array.isArray(valueModeSummary.value?.breakpointComparisons)
    ? valueModeSummary.value.breakpointComparisons
    : []
  return list
    .filter((bp) => bp && Number.isFinite(Number(bp.bestExpectedChaos)))
    .map((bp) => {
      const baseSrc = priceSourceLabel(bp.basePriceSource)
      const basePart = Number(bp.baseMarketChaos) > 0
        ? `底材 ${formatPrimaryPrice(bp.baseMarketChaos, dcRate.value)}（${baseSrc}）`
        : `底材 ${formatPrimaryPrice(bp.bestBaseCostChaos || 0, dcRate.value)}（${baseSrc}）`
      const gainPart = !bp.isOriginal && Number(bp.blockedJunkPercent) > 0.5
        ? `，过滤杂词权重 ${Number(bp.blockedJunkPercent).toFixed(1).replace(/\.0$/, '')}%`
        : ''
      return `${bp.bracketLabel}：总期望 ${formatPrimaryPrice(bp.bestExpectedChaos, dcRate.value)}（${basePart}${gainPart}）`
    })
})

function formatValueModePlanTooltip(plan) {
  if (!plan) return ''
  const bracket = formatValueModeBracketLabel(plan.itemLevelBracket, plan.recommendedItemLevel)
  const baseSrc = priceSourceLabel(plan.baseMarketQuote?.priceSource || 'fallback')
  const gainText = !plan.itemLevelBracket?.isOriginal && Number(plan.blockedJunkPercent) > 0.5
    ? `，已过滤高物等杂词权重 ${Number(plan.blockedJunkPercent).toFixed(1).replace(/\.0$/, '')}%`
    : ''
  return `推荐起手底材 ${bracket}（底材计价来源：${baseSrc}${gainText}）`
}

const planOnlySkipNotice = computed(() => {
  const plan = selectedPlan.value
  if (!plan) return ''
  const anyStageHasSkip = (plan.stages || []).some((st) => Boolean(formatStagePoolSkipNotice(st)))
  if (anyStageHasSkip) return ''
  return formatStagePoolSkipNotice(plan)
})

const isExactAnalytical = computed(() => {
  const ci = selectedPlan.value?.expectedChaosConfidence95
  if (!ci) return false
  if (Array.isArray(ci) && ci.length === 2) {
    return Math.abs(Number(ci[0]) - Number(ci[1])) < 1e-6
  }
  if (typeof ci === 'object') {
    const low = ci.low ?? ci.lower ?? ci.min
    const high = ci.high ?? ci.upper ?? ci.max
    if (Number.isFinite(Number(low)) && Number.isFinite(Number(high))) {
      return Math.abs(Number(low) - Number(high)) < 1e-6
    }
  }
  return false
})

const confidenceText = computed(() => {
  const ci = selectedPlan.value?.expectedChaosConfidence95
  if (!ci) return ''
  if (isExactAnalytical.value) {
    return '精确解析解（无抽样误差）'
  }
  if (Array.isArray(ci) && ci.length === 2 && Number.isFinite(Number(ci[0])) && Number.isFinite(Number(ci[1]))) {
    return `${formatPrimaryPrice(ci[0], dcRate.value)} ~ ${formatPrimaryPrice(ci[1], dcRate.value)}`
  }
  if (typeof ci === 'object') {
    const low = ci.low ?? ci.lower ?? ci.min
    const high = ci.high ?? ci.upper ?? ci.max
    if (Number.isFinite(Number(low)) && Number.isFinite(Number(high))) {
      return `${formatPrimaryPrice(low, dcRate.value)} ~ ${formatPrimaryPrice(high, dcRate.value)}`
    }
  }
  if (Number.isFinite(Number(ci)) && Number(ci) > 0) {
    return `± ${formatChaosAmount(ci)}`
  }
  return ''
})

function formatDeltaVsTop1(plan) {
  const topChaos = Number(plans.value[0]?.expectedChaos)
  const curChaos = Number(plan?.expectedChaos)
  if (!(topChaos > 0) || !Number.isFinite(curChaos)) return ''
  const pct = ((curChaos - topChaos) / topChaos) * 100
  if (pct <= 0.05) return '持平最优'
  return `+${pct.toFixed(1).replace(/\.0$/, '')}%`
}

function stageCostShare(stage) {
  const total = Number(selectedPlan.value?.expectedChaos)
  const sub = Number(stage?.expectedChaos)
  if (!(total > 0) || !Number.isFinite(sub) || sub < 0) return null
  return Math.min(100, Math.round((sub / total) * 100))
}

function resolveResourceIcon(resourceId) {
  if (!resourceId) return getCurrencyIcon('currency:chaos').fallbackSrc
  return materialIconSrc(resourceId) || getCurrencyIcon(resourceId).fallbackSrc
}

function isOverrideSource(source) {
  const s = String(source || '').toLowerCase()
  return s.includes('override') || s === 'manual'
}

defineExpose({ alternativesExpanded, toggleAlternatives })
</script>

<style scoped lang="less">
.optimal-paths-card {
  border-color: var(--border-base);
  background: var(--surface-1);
  :deep(.el-card__header) { padding: 10px 14px; }
  :deep(.el-card__body) { padding: 12px 14px; }
}

.paths-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.paths-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.paths-title {
  font-size: 14px;
  color: var(--text-primary);
}

.evaluated-count {
  font-size: 12px;
  color: var(--text-secondary);
}

.paths-alert {
  margin-bottom: 12px;
}

.routes-stack {
  display: grid;
  gap: 10px;
  margin-bottom: 16px;
}

.route-plan-card {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--surface-2);
  color: var(--text-primary);
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;

  &:hover {
    border-color: var(--control-hover-border);
  }
  &.is-active {
    border-color: var(--brand-color);
    background: var(--el-color-primary-light-9);
    box-shadow: inset 0 0 0 1px var(--brand-color);
  }
  &.is-alternative {
    padding: 10px 12px;
    gap: 8px;
  }
}

.route-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  flex-wrap: wrap;
}

.route-badges {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  min-width: 0;
}

.rank-pill {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 700;
  background: var(--el-fill-color-dark);
  color: var(--text-primary);
  &.is-gold {
    background: var(--brand-color);
    color: var(--brand-on-color, #15110a);
  }
}

.summary-tag {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 600;
  background: var(--surface-1);
  border: 1px solid var(--border-lighter);
  color: var(--text-regular);
}

.delta-pill {
  padding: 2px 7px;
  border-radius: 4px;
  font-size: 11px;
  font-family: var(--font-numeric);
  background: var(--el-fill-color-light);
  color: var(--text-secondary);
  &.is-best {
    color: var(--el-color-success);
    background: var(--el-color-success-light-9);
    border: 1px solid var(--el-color-success-light-7);
    font-weight: 600;
  }
  &.is-warn {
    color: var(--el-color-warning);
    background: var(--el-color-warning-light-9);
    border: 1px solid var(--el-color-warning-light-7);
    font-weight: 600;
  }
}

.variant-chip {
  font-size: 12px;
  color: var(--text-secondary);
}

.route-metrics {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-left: auto;
}

.route-metric-main {
  display: flex;
  align-items: baseline;
  gap: 6px;
  small { font-size: 11px; color: var(--text-secondary); }
}

.route-expected {
  font-size: 17px;
  font-weight: 700;
  font-family: var(--font-numeric);
  color: var(--brand-color);
}

.route-chaos-sub {
  font-size: 11.5px;
  font-family: var(--font-numeric);
  color: var(--text-secondary);
}

.route-metric-sub {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  font-family: var(--font-numeric);
  color: var(--text-regular);
}

.inspect-status-pill {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
  background: var(--surface-1);
  border: 1px solid var(--border-base);
  color: var(--text-secondary);
  &.is-current {
    color: var(--brand-color);
    border-color: var(--el-color-primary-light-5);
    font-weight: 600;
  }
}

/* Step-by-step ordered rows inside each route card */
.route-steps-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 5px;

  &.is-compact {
    gap: 4px;
    .route-step-row { padding: 5px 9px; }
  }
}

.route-step-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 6px 10px;
  border-radius: 5px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-1);
}

.recomb-fee-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 6px 10px;
  border-radius: 5px;
  border: 1px solid var(--border-base);
  background: var(--surface-1);
  font-size: 11.5px;
  color: var(--text-regular);
}

.recomb-fee-tag {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning);
  border: 1px solid var(--el-color-warning-light-7);
}

.recomb-base-sep {
  color: var(--text-secondary);
}

.recomb-base-hint {
  color: var(--text-secondary);
}

.recomb-base-price-btn {
  padding: 0 2px;
  height: auto;
  font-size: 11.5px;
}

.variant-switch-hint {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
  padding: 7px 11px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--surface-2);
  font-size: 12px;
  color: var(--text-regular);
}

.variant-switch-tag {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  background: var(--el-fill-color-light);
  border: 1px solid var(--border-base);
  flex-shrink: 0;
}

.variant-switch-text {
  flex: 1;
  min-width: 180px;
  line-height: 1.45;
}

.variant-switch-btn {
  flex-shrink: 0;
}

.friction-hint-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 5px 10px;
  border-radius: 5px;
  border: 1px solid var(--border-lighter);
  background: var(--el-fill-color-extra-light);
  font-size: 11.5px;
  color: var(--text-secondary);
}

.friction-hint-tag {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  background: var(--el-fill-color-light);
  color: var(--text-regular);
  border: 1px solid var(--border-base);
  flex-shrink: 0;
}

.friction-hint-text {
  line-height: 1.45;
  word-break: break-word;
}

.callout-box.is-recomb-fee {
  border-color: var(--el-color-warning-light-7);
  background: var(--el-color-warning-light-9);
  .callout-tag {
    background: var(--el-color-warning);
    color: #fff;
  }
}

.step-idx-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 700;
  font-family: var(--font-numeric);
  color: var(--brand-color);
  background: var(--el-color-primary-light-9);
  border: 1px solid var(--el-color-primary-light-5);
}

.step-main-text {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  flex: 1;
  min-width: 0;
}

.step-phase-tag {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--el-fill-color-light);
}

.step-action-label {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--text-primary);
}

.step-right-pills {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  margin-left: auto;
}

.step-prob-pill {
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 11px;
  font-family: var(--font-numeric);
  color: var(--text-regular);
  background: var(--el-fill-color-extra-light);
  border: 1px solid var(--border-lighter);
  &.is-det {
    color: var(--text-secondary);
  }
}

.step-cost-pill {
  min-width: 58px;
  text-align: right;
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 600;
  font-family: var(--font-numeric);
  color: var(--brand-color);
  background: var(--el-color-primary-light-9);
}

/* Collapsible Alternatives Bar & Full-Width Vertical List */
.alternatives-wrapper {
  display: grid;
  gap: 8px;
}

.alternatives-toggle-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border-radius: 6px;
  border: 1px dashed var(--border-base);
  background: var(--surface-2);
}

.alternatives-summary {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.alt-bar-title {
  font-size: 12.5px;
  color: var(--text-primary);
}

.alt-bar-range {
  font-size: 12px;
  font-family: var(--font-numeric);
  color: var(--text-secondary);
}

.alt-selected-indicator {
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--brand-color);
  background: var(--el-color-primary-light-9);
  border: 1px solid var(--el-color-primary-light-5);
}

.alternatives-vertical-list {
  display: grid;
  grid-template-columns: 1fr;
  gap: 8px;
}

.selected-plan-body {
  display: grid;
  gap: 14px;
}

.plan-overview-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(165px, 1fr));
  gap: 10px;
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-2);
}

.overview-item {
  display: grid;
  gap: 2px;
  small { font-size: 11px; color: var(--text-secondary); }
  b { font-size: 13px; color: var(--text-primary); font-family: var(--font-numeric); }
  b.is-accent { color: var(--brand-color); }
}

.section-subhead {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 8px;
  b { font-size: 13px; color: var(--text-primary); }
  small { font-size: 11px; color: var(--text-secondary); }
}

.stage-timeline {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 10px;
}

.stage-node {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr);
  gap: 10px;
}

.stage-rail {
  display: flex;
  flex-direction: column;
  align-items: center;
}

.stage-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  font-size: 12px;
  font-weight: 700;
  font-family: var(--font-numeric);
  background: var(--el-color-primary-light-9);
  border: 1px solid var(--brand-color);
  color: var(--brand-color);
  flex-shrink: 0;
}

.stage-connector {
  flex: 1;
  width: 2px;
  margin-top: 4px;
  background: var(--border-base);
}

.stage-card {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--surface-2);
}

.stage-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.stage-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.stage-title {
  font-size: 13px;
  color: var(--text-primary);
}

.method-pill {
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  background: var(--pob-craft-bg, var(--el-fill-color-light));
  border: 1px solid var(--pob-craft-border, var(--border-base));
  color: var(--pob-craft-text, var(--text-regular));
}

.stage-head-right {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.stage-cost {
  font-size: 13px;
  font-family: var(--font-numeric);
  color: var(--brand-color);
}

.stage-share {
  font-size: 11px;
  color: var(--text-secondary);
}

.stage-action-summary-wrap {
  display: grid;
  gap: 5px;
}

.stage-action-summary {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-primary);
}

.stage-action-lead {
  color: var(--text-regular);
}

.stage-substeps-list,
.flow-substeps-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 4px;
}

.stage-substeps-list {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-primary);
}

.flow-substeps-list {
  margin-top: 3px;
  font-size: 12px;
  line-height: 1.48;
  color: var(--text-primary);
}

.stage-substep-item {
  display: flex;
  align-items: flex-start;
  gap: 5px;
}

.substep-marker {
  flex-shrink: 0;
  font-weight: 600;
  color: var(--brand-color);
}

.substep-text {
  min-width: 0;
  word-break: break-word;
}

.flow-body {
  flex: 1;
  min-width: 0;
}

.flow-head-line {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
}

.attempt-costs-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.attempt-label {
  font-size: 11px;
  color: var(--text-secondary);
}

.attempt-cost-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 4px;
  background: var(--surface-1);
  border: 1px solid var(--border-lighter);
  font-size: 11.5px;
  color: var(--text-regular);
  font-family: var(--font-numeric);
}

.res-icon {
  width: 17px;
  height: 17px;
  object-fit: contain;
  flex-shrink: 0;
}

.callout-box {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  padding: 6px 10px;
  border-radius: 5px;
  font-size: 12px;
  line-height: 1.5;
  &.is-blocking {
    background: var(--pob-craft-bg, var(--el-color-info-light-9));
    border: 1px solid var(--pob-craft-border, var(--el-color-info-light-5));
    color: var(--text-primary);
  }
  &.is-pool-target,
  &.is-pool-skip,
  &.is-dynamic-bench {
    background: var(--surface-1);
    border: 1px solid var(--border-base);
    color: var(--text-regular);
  }
}

.callout-tag {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 11px;
  font-weight: 700;
  background: var(--pob-craft-accent, var(--el-color-info));
  color: #fff;
  &.is-neutral {
    background: var(--el-fill-color-darker, var(--el-fill-color));
    color: var(--text-primary);
  }
}

.stage-metrics-bar {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 5px 9px;
  border-radius: 4px;
  background: var(--el-fill-color-extra-light);
  font-size: 12px;
  color: var(--text-regular);
  b {
    color: var(--text-primary);
    font-family: var(--font-numeric);
  }
}

.stage-flow-notes {
  display: grid;
  gap: 5px;
}

.flow-line {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 4px;
  font-size: 12px;
  line-height: 1.45;
  &.is-success {
    background: var(--el-color-success-light-9);
    border: 1px solid var(--el-color-success-light-7);
    color: var(--text-primary);
    .flow-icon { color: var(--el-color-success); font-weight: 700; }
  }
  &.is-fallback {
    background: var(--el-color-warning-light-9);
    border: 1px solid var(--el-color-warning-light-7);
    color: var(--text-primary);
    .flow-icon { color: var(--el-color-warning); font-weight: 700; }
  }
}

.breakeven-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 8px;
}

.breakeven-card {
  display: grid;
  gap: 4px;
  padding: 9px 11px;
  border-radius: 5px;
  border: 1px solid var(--el-color-primary-light-7);
  background: var(--surface-2);
}

.breakeven-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  strong { font-size: 12.5px; color: var(--text-primary); }
}

.breakeven-threshold {
  font-size: 12px;
  font-weight: 700;
  font-family: var(--font-numeric);
  color: var(--brand-color);
}

.breakeven-desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-regular);
  line-height: 1.45;
}

.shopping-table-wrap {
  width: 100%;
  overflow-x: auto;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--surface-2);
}

.shopping-native-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;

  th,
  td {
    padding: 8px 10px;
    border-bottom: 1px solid var(--border-lighter);
  }

  thead th {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-secondary);
    background: var(--el-fill-color-light);
    white-space: nowrap;
  }

  tbody tr:last-child td {
    border-bottom: none;
  }

  tbody tr:hover {
    background: var(--surface-hover);
  }

  .col-name { text-align: left; min-width: 180px; }
  .col-num { text-align: right; white-space: nowrap; }
  .col-src { text-align: center; width: 110px; white-space: nowrap; }
}

.shopping-res-cell {
  display: flex;
  align-items: center;
  gap: 7px;
}

.res-name {
  color: var(--text-primary);
  font-weight: 500;
}

.num-cell {
  font-family: var(--font-numeric);
}

.subtotal-text {
  color: var(--brand-color);
}

.scope-footer {
  display: grid;
  gap: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--border-lighter);
  font-size: 11.5px;
  color: var(--text-secondary);
}

.scope-meta-row {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  b { color: var(--text-regular); }
}

.scope-notice,
.unpriced-warn {
  margin: 0;
  line-height: 1.5;
}

.unpriced-warn {
  color: var(--el-color-warning);
}

.paths-skeleton {
  padding: 12px 0;
}

.paths-diagnostic-empty {
  display: grid;
  gap: 8px;
  padding: 16px 18px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--surface-2);

  &.is-warning {
    border-color: var(--el-color-warning-light-5);
    background: var(--el-color-warning-light-9);
  }
  &.is-error {
    border-color: var(--el-color-danger-light-5);
    background: var(--el-color-danger-light-9);
  }
}

.diagnostic-title {
  font-size: 13.5px;
  color: var(--text-primary);
}

.diagnostic-desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-regular);
}

.missing-price-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.missing-price-chip {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 12px;
  border: 1px solid var(--el-color-warning-light-5);
  background: var(--surface-1);
  color: var(--text-primary);
}

.uncertainty-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  color: #9a5b13;
  background: rgba(230, 162, 60, 0.14);
  border: 1px solid rgba(217, 138, 30, 0.42);
  cursor: help;
}

:global(html.dark) .uncertainty-pill,
:global([data-theme='dark']) .uncertainty-pill {
  color: #f6c970;
  background: rgba(245, 196, 105, 0.16);
  border-color: rgba(245, 196, 105, 0.48);
}

.diagnostic-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 4px;
}

.value-mode-ranges-box {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--surface-2);
}

.value-mode-ranges-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.value-mode-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.value-mode-box-title {
  font-size: 12.5px;
  color: var(--text-primary);
}

.value-mode-status-pill {
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  &.is-success {
    color: var(--el-color-success);
    background: var(--el-color-success-light-9);
    border: 1px solid var(--el-color-success-light-7);
  }
  &.is-neutral {
    color: var(--text-secondary);
    background: var(--surface-1);
    border: 1px solid var(--border-lighter);
  }
}

.value-mode-empty-hint {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-secondary);
  padding: 4px 8px;
  border-radius: 4px;
  background: var(--surface-1);
  border: 1px dashed var(--border-lighter);
}

.value-mode-compare-trigger {
  font-size: 11.5px;
  color: var(--text-secondary);
  cursor: help;
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-1);
}

.value-mode-tooltip-list {
  display: grid;
  gap: 4px;
  max-width: 420px;
}

.value-mode-tooltip-title {
  font-weight: 600;
  margin-bottom: 2px;
}

.value-mode-tooltip-item {
  font-size: 12px;
  line-height: 1.45;
}

.tier-range-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 6px;
}

.tier-range-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 4px;
  border: 1px solid var(--border-lighter);
  background: var(--surface-1);
  font-size: 12px;
  min-width: 0;
}

.tier-range-side {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: 3px;
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--el-fill-color-light);
}

.tier-range-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
}

.tier-range-pool {
  flex-shrink: 0;
  font-size: 10.5px;
  color: var(--text-secondary);
}

.tier-range-val {
  flex-shrink: 0;
  font-family: var(--font-numeric);
  font-size: 11.5px;
  color: var(--text-primary);
  padding: 1px 6px;
  border-radius: 3px;
  background: var(--el-fill-color-light);
}

@media (max-width: 720px) {
  .route-step-row {
    flex-wrap: wrap;
  }
  .step-right-pills {
    width: 100%;
    justify-content: flex-end;
    padding-left: 29px;
  }
}
</style>
