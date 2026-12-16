<template>
  <section v-if="report" class="rec-section">
    <el-tabs v-model="activeTab">
      <!-- 1. 综合推荐（按优化点合并，主推最高提升，次级收起） -->
      <el-tab-pane :label="`综合推荐 (${overviewGroups.length})`" name="overview">
        <p class="tab-intro">以下方案均已通过本地 PoB 真实试算与硬约束守卫；同一优化点的多个备选方案（含已扫描的市集最优装）已合并，默认显示最高提升项，点击可展开次级备选。</p>
        <div v-if="!overviewGroups.length" class="empty-tip">当前构筑基础维度已较完善，建议切到「市集换装试算」或导入「参考 PoB」进一步挖掘高阶提升。</div>
        <div v-else class="card-list">
          <div
            v-for="group in overviewGroups"
            :key="group.groupKey"
            class="group-shell"
          >
            <div class="upgrade-card" :class="{ selected: store.selectedIds.has(group.primary.id), 'tradeoff-card': isSoftTradeoff(group.primary) }">
              <div class="card-main">
                <div class="card-title-row">
                  <el-checkbox
                    v-if="group.primary.patch"
                    :model-value="store.selectedIds.has(group.primary.id)"
                    @change="() => store.toggleSelectCard(group.primary)"
                  />
                  <el-tag v-else size="small" type="info" effect="plain">仅供参考</el-tag>
                  <el-tag size="small" :type="categoryTagType(group.primary.category)" effect="plain">
                    {{ categoryLabel(group.primary.category) }}
                  </el-tag>
                  <el-tag v-if="group.primary.category === 'trade' && group.primary.slotName" size="small" effect="plain">
                    {{ slotLabel(group.primary.slotName) }}
                  </el-tag>
                  <el-tag
                    v-if="group.primary.category === 'trade' && group.primary.sourceKind"
                    size="small"
                    :type="sourceKindTagType(group.primary.sourceKind)"
                    effect="plain"
                  >
                    {{ sourceKindLabel(group.primary.sourceKind) }}
                  </el-tag>
                  <el-tag v-if="group.primary.priceText" size="small" type="warning">
                    {{ group.primary.priceText }}
                  </el-tag>
                  <el-tooltip
                    v-if="group.primary.valuePerDivine != null"
                    content="按预算内最高真实提升排序，性价比仅作参考"
                    placement="top"
                  >
                    <el-tag size="small" type="success" effect="plain">
                      性价比 {{ group.primary.valuePerDivine }}/D
                    </el-tag>
                  </el-tooltip>
                  <el-tag v-if="group.primary.instantBuyout" size="small" type="primary" effect="plain">一口价</el-tag>
                  <el-tag
                    v-if="group.primary.category === 'passive'"
                    size="small"
                    :type="passiveSubTypeTagType(group.primary)"
                    effect="plain"
                  >
                    {{ passiveSubTypeLabel(group.primary) }}
                  </el-tag>
                  <el-tag
                    v-if="group.primary.category === 'gem' && group.primary.isMainGroup === false"
                    size="small"
                    type="info"
                    effect="plain"
                  >
                    {{ group.primary.groupLabel ? `辅助组 · ${group.primary.groupLabel}` : '非主技能组' }}
                  </el-tag>
                  <el-tag
                    v-if="group.primary.category === 'anoint' && group.primary.oilCostLabel"
                    size="small"
                    :type="oilCostTagType(group.primary.oilCostTier)"
                    effect="plain"
                  >
                    {{ group.primary.oilCostLabel }}
                  </el-tag>
                  <el-tag
                    v-if="group.primary.category === 'reference'"
                    size="small"
                    :type="referenceSubTypeTagType(group.primary)"
                    effect="plain"
                  >
                    {{ referenceSubTypeLabel(group.primary) }}
                  </el-tag>
                  <el-tag v-if="isSoftTradeoff(group.primary)" size="small" type="warning" effect="dark">机制权衡</el-tag>
                  <strong>{{ group.primary.title }}</strong>
                </div>
                <p v-if="group.primary.subtitle" class="card-sub">{{ group.primary.subtitle }}</p>
                <div v-if="group.primary.craftingSteps?.length" class="craft-steps-row">
                  <span class="craft-steps-caption">改造步骤：</span>
                  <span
                    v-for="(step, sIdx) in group.primary.craftingSteps"
                    :key="sIdx"
                    class="craft-step-pill"
                    :class="craftStepClass(step.type)"
                  >
                    {{ step.label }}
                  </span>
                </div>
                <div v-if="group.primary.repairabilityTips?.length" class="repair-line">
                  可修复提示：{{ group.primary.repairabilityTips.join('；') }}
                </div>
                <div v-if="group.primary.warnings?.length" :class="isSoftTradeoff(group.primary) ? 'warn-tradeoff' : 'warn-line'">
                  ⚠ {{ group.primary.warnings.join('；') }}
                </div>
                <div v-if="group.alternatives.length" class="alt-toggle-row">
                  <el-button link size="small" type="primary" @click="toggleGroup(`ov:${group.groupKey}`)">
                    {{ isExpanded(`ov:${group.groupKey}`) ? `收起其余 ${group.alternatives.length} 个次级方案 ▲` : `展开其余 ${group.alternatives.length} 个次级方案 ▼` }}
                  </el-button>
                </div>
              </div>
              <div class="card-right-col">
                <div class="card-metrics">
                  <template v-if="isInfoOnlyCard(group.primary)">
                    <span class="delta-pill neu">差异参考</span>
                  </template>
                  <template v-else>
                    <span class="delta-pill" :class="deltaClass(group.primary.delta?.dpsPct)">DPS {{ fmtPct(group.primary.delta?.dpsPct) }}</span>
                    <span class="delta-pill" :class="deltaClass(group.primary.delta?.ehpPct)">EHP {{ fmtPct(group.primary.delta?.ehpPct) }}</span>
                  </template>
                </div>
                <div class="card-actions-inline">
                  <el-button
                    v-if="canTravelToHideout(group.primary)"
                    size="small"
                    type="primary"
                    plain
                    :loading="isTravellingCard(group.primary)"
                    :disabled="Boolean(travellingCardId) && !isTravellingCard(group.primary)"
                    @click="travelToHideout(group.primary)"
                  >
                    前往藏身处
                  </el-button>
                  <el-button
                    v-if="canLocatePassive(group.primary)"
                    size="small"
                    type="primary"
                    plain
                    @click="openPassiveLocator(group.primary)"
                  >
                    查看位置
                  </el-button>
                </div>
              </div>
            </div>

            <div v-if="group.alternatives.length && isExpanded(`ov:${group.groupKey}`)" class="alt-list">
              <div
                v-for="alt in group.alternatives"
                :key="alt.id"
                class="upgrade-card alt-card"
                :class="{ selected: store.selectedIds.has(alt.id), 'tradeoff-card': isSoftTradeoff(alt) }"
              >
                <div class="card-main">
                  <div class="card-title-row">
                    <el-checkbox
                      v-if="alt.patch"
                      :model-value="store.selectedIds.has(alt.id)"
                      @change="() => store.toggleSelectCard(alt)"
                    />
                    <el-tag size="small" type="info" effect="plain">备选</el-tag>
                    <el-tag
                      v-if="alt.category === 'trade' && alt.sourceKind"
                      size="small"
                      :type="sourceKindTagType(alt.sourceKind)"
                      effect="plain"
                    >
                      {{ sourceKindLabel(alt.sourceKind) }}
                    </el-tag>
                    <el-tag v-if="alt.priceText" size="small" type="warning">{{ alt.priceText }}</el-tag>
                    <el-tag v-if="alt.category === 'passive'" size="small" :type="passiveSubTypeTagType(alt)" effect="plain">
                      {{ passiveSubTypeLabel(alt) }}
                    </el-tag>
                    <el-tag v-if="isSoftTradeoff(alt)" size="small" type="warning" effect="dark">机制权衡</el-tag>
                    <strong>{{ alt.title }}</strong>
                  </div>
                  <p v-if="alt.subtitle" class="card-sub">{{ alt.subtitle }}</p>
                  <div v-if="alt.craftingSteps?.length" class="craft-steps-row">
                    <span class="craft-steps-caption">改造步骤：</span>
                    <span
                      v-for="(step, sIdx) in alt.craftingSteps"
                      :key="sIdx"
                      class="craft-step-pill"
                      :class="craftStepClass(step.type)"
                    >
                      {{ step.label }}
                    </span>
                  </div>
                  <div v-if="alt.warnings?.length" :class="isSoftTradeoff(alt) ? 'warn-tradeoff' : 'warn-line'">
                    ⚠ {{ alt.warnings.join('；') }}
                  </div>
                </div>
                <div class="card-right-col">
                  <div class="card-metrics">
                    <template v-if="isInfoOnlyCard(alt)">
                      <span class="delta-pill neu">差异参考</span>
                    </template>
                    <template v-else>
                      <span class="delta-pill" :class="deltaClass(alt.delta?.dpsPct)">DPS {{ fmtPct(alt.delta?.dpsPct) }}</span>
                      <span class="delta-pill" :class="deltaClass(alt.delta?.ehpPct)">EHP {{ fmtPct(alt.delta?.ehpPct) }}</span>
                    </template>
                  </div>
                  <div class="card-actions-inline">
                    <el-button
                      v-if="canTravelToHideout(alt)"
                      size="small"
                      type="primary"
                      plain
                      :loading="isTravellingCard(alt)"
                      :disabled="Boolean(travellingCardId) && !isTravellingCard(alt)"
                      @click="travelToHideout(alt)"
                    >
                      前往藏身处
                    </el-button>
                    <el-button
                      v-if="canLocatePassive(alt)"
                      size="small"
                      link
                      type="primary"
                      @click="openPassiveLocator(alt)"
                    >
                      查看位置
                    </el-button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </el-tab-pane>

      <!-- 2. 市集换装试算 -->
      <el-tab-pane label="市集换装试算" name="trade">
        <div class="trade-toolbar">
          <div class="trade-toolbar-left">
            <el-button
              type="primary"
              size="small"
              :loading="store.tradeScanningTop"
              :disabled="Boolean(store.tradeScanningSlot)"
              @click="store.scanTradeTop()"
            >
              一键扫描 Top 3 潜力槽位
            </el-button>
            <el-button
              v-if="store.tradeScanningTop || store.tradeScanningSlot"
              size="small"
              type="danger"
              plain
              @click="store.cancelTradeScan()"
            >
              停止扫描
            </el-button>
            <div class="trade-budget-control">
              <span class="trade-budget-label">单件预算上限 (D)</span>
              <el-input-number
                v-model="store.preferences.budgetDivine"
                size="small"
                :min="0.5"
                :max="10000"
                :step="5"
                controls-position="right"
                class="trade-budget-input"
              />
            </div>
            <el-checkbox v-model="showIntercepted" size="small">显示被硬约束拦截的潜在好胚子</el-checkbox>
          </div>
          <span v-if="store.progressText && (store.tradeScanningSlot || store.tradeScanningTop)" class="scan-status">
            {{ store.progressText }}
          </span>
        </div>

        <el-alert v-if="store.tradeError" :title="store.tradeError" type="error" :closable="false" show-icon class="mb-12" />

        <div class="slots-list">
          <div v-for="slot in slotWeights" :key="slot.slotName" class="slot-block">
            <div class="slot-header">
              <div class="slot-info">
                <strong>{{ slotLabel(slot.slotName) }}</strong>
                <span class="slot-item-name">{{ slot.itemNameZh || slot.baseNameZh || slot.itemName || slot.baseName || '未装备' }}</span>
                <template v-if="slot.isUnique">
                  <el-tooltip
                    v-if="slot.hasUniqueMechanic"
                    :content="slot.uniqueMechanicReason || '该暗金含特殊构筑机制，替换前请确认流派运转与手感影响'"
                    placement="top"
                  >
                    <el-tag size="small" type="warning" effect="plain" class="cursor-help">含特殊机制</el-tag>
                  </el-tooltip>
                  <el-tag v-else size="small" type="success" effect="plain">暗金（可自由替换）</el-tag>
                </template>
                <el-tag size="small" effect="plain">换装潜力 {{ slot.potentialScore }}</el-tag>
              </div>
              <div class="slot-actions">
                <el-button
                  size="small"
                  type="primary"
                  plain
                  :loading="store.tradeScanningSlot === slot.slotName"
                  :disabled="Boolean(store.tradeScanningSlot || store.tradeScanningTop)"
                  @click="store.scanTradeSlot(slot.slotName)"
                >
                  {{ tradeResults[slot.slotName] ? '重新试算市集' : '市集寻装试算' }}
                </el-button>
              </div>
            </div>

            <!-- 脱装缺口摘要 -->
            <div v-if="resolveSlotGap(slot)" class="slot-gap-row">
              <template v-if="slotGapItems(slot).length">
                <span class="slot-gap-badge has-gap">
                  脱装缺口：{{ slotGapItems(slot).join(' · ') }}
                </span>
              </template>
              <span v-else class="slot-gap-badge no-gap">脱装无硬缺口</span>
            </div>

            <div class="weight-tags" v-if="slot.statWeights?.length">
              <span class="weight-caption">PoB 最高收益词缀：</span>
              <el-tag v-for="w in slot.statWeights.slice(0, 5)" :key="w.id" size="small" type="info" effect="plain">
                {{ w.label }} (+{{ w.gainScore }})
              </el-tag>
            </div>

            <!-- 保留当前词缀（市集检索硬过滤条件） -->
            <div v-if="slot.currentMods?.length" class="retain-box">
              <div class="retain-header">
                <div class="retain-header-left">
                  <span class="retain-caption">保留当前词缀（市集必选）：</span>
                  <el-tag
                    size="small"
                    :type="retainedListForSlot(slot).length ? 'warning' : 'info'"
                    effect="plain"
                  >
                    {{ retainedListForSlot(slot).length ? `已锁定 ${retainedListForSlot(slot).length} 条` : '不限词缀' }}
                  </el-tag>
                  <span v-if="isRetainedDirty(slot)" class="retain-dirty-tip">
                    条件已变更，请点击「重新试算市集」生效
                  </span>
                </div>
                <div class="retain-header-actions">
                  <el-button
                    v-if="hasRecommendedRetain(slot)"
                    link
                    size="small"
                    type="primary"
                    @click="store.resetRetainedModsToCore(slot)"
                  >
                    仅留核心
                  </el-button>
                  <el-button
                    v-if="retainedListForSlot(slot).length"
                    link
                    size="small"
                    @click="store.clearRetainedMods(slot)"
                  >
                    清空锁定
                  </el-button>
                </div>
              </div>
              <div class="retain-mod-list">
                <div
                  v-for="mod in sortedCurrentMods(slot)"
                  :key="mod.modKey"
                  class="retain-mod-chip"
                  :class="{
                    active: isModRetained(slot, mod.modKey),
                    disabled: !mod.queryable,
                    recommended: mod.recommendedRetain
                  }"
                  :title="mod.queryable ? mod.textEn : `${mod.textEn}（暂不支持官方市集直接筛选）`"
                  @click="mod.queryable && store.toggleRetainedMod(slot, mod)"
                >
                  <span class="retain-check" aria-hidden="true">{{ isModRetained(slot, mod.modKey) ? '✓' : '' }}</span>
                  <span v-if="modSourceBadge(mod)" class="retain-source-badge">{{ modSourceBadge(mod) }}</span>
                  <span class="retain-mod-text">{{ mod.textZh }}</span>
                  <span v-if="mod.recommendedRetain && mod.retainReason" class="retain-reason-badge">{{ mod.retainReason }}</span>
                  <span
                    v-if="isModRetained(slot, mod.modKey) && mod.hasValue"
                    class="retain-min-wrap"
                    @click.stop
                  >
                    <span class="retain-min-op">≥</span>
                    <input
                      type="number"
                      class="retain-min-input"
                      :value="getRetainedMin(slot, mod.modKey)"
                      placeholder="不限"
                      @input="onRetainedMinInput(slot, mod.modKey, $event)"
                    />
                  </span>
                </div>
              </div>
            </div>

            <!-- 已拉取并 PoB 试算的在售挂单（主推第 1 件，其余挂单收起） -->
            <div v-if="tradeResults[slot.slotName]" class="trade-result-box">
              <div class="trade-result-meta">
                <span>
                  <template v-if="tradeResults[slot.slotName].budgetDivine != null">
                    预算 ≤{{ tradeResults[slot.slotName].budgetDivine }}D ·
                  </template>
                  <template v-if="tradeResults[slot.slotName].retainedMods?.length">
                    必留 {{ tradeResults[slot.slotName].retainedMods.length }} 词缀 ·
                  </template>
                  市集匹配 {{ tradeResults[slot.slotName].totalMatched }} 件 · 验算通过 {{ tradeResults[slot.slotName].recommended.length }} 件
                  <template v-if="tradeResults[slot.slotName].intercepted.length">
                    · 约束拦截 {{ tradeResults[slot.slotName].intercepted.length }} 件
                  </template>
                  <template v-if="tradeResults[slot.slotName].skippedCount">
                    · 跳过无法识别 {{ tradeResults[slot.slotName].skippedCount }} 件
                  </template>
                  · 按预算内最高提升排序
                </span>
                <div class="trade-meta-actions">
                  <el-button
                    v-if="tradeResults[slot.slotName].diagnostics"
                    link
                    size="small"
                    type="info"
                    @click="toggleGroup(`diag:${slot.slotName}`)"
                  >
                    {{ isExpanded(`diag:${slot.slotName}`) ? '收起检索诊断 ▲' : '查看检索诊断 ▼' }}
                  </el-button>
                  <el-button link size="small" type="primary" @click="openTrade(tradeResults[slot.slotName].officialSearchUrl)">
                    打开官方市集筛选页（一口价） ↗
                  </el-button>
                </div>
              </div>

              <!-- 可折叠检索诊断面板 -->
              <div
                v-if="tradeResults[slot.slotName].diagnostics && isExpanded(`diag:${slot.slotName}`)"
                class="diag-panel"
              >
                <div class="diag-row">
                  <span class="diag-label">多路召回：</span>
                  <div class="diag-routes">
                    <span
                      v-for="(route, rIdx) in tradeResults[slot.slotName].diagnostics.routes || []"
                      :key="`${route.key}-${rIdx}`"
                      class="diag-route-chip"
                    >
                      <strong>{{ route.label || route.key }}</strong>
                      · 匹配 {{ route.totalMatched ?? 0 }} / 拉取 {{ route.fetched ?? 0 }} / 通过 {{ route.passed ?? 0 }}
                      <el-button
                        v-if="route.searchUrl"
                        link
                        size="small"
                        type="primary"
                        class="diag-route-link"
                        @click="openTrade(route.searchUrl)"
                      >
                        ↗
                      </el-button>
                    </span>
                  </div>
                </div>
                <div class="diag-row">
                  <span class="diag-label">试算与改造：</span>
                  <span class="diag-text">
                    去重挂单 {{ tradeResults[slot.slotName].diagnostics.totalUniqueListings ?? 0 }} 件
                    · 试算变体 {{ tradeResults[slot.slotName].diagnostics.totalVariantsEvaluated ?? 0 }} 次
                    · 改造胜出 {{ tradeResults[slot.slotName].diagnostics.craftedWins ?? 0 }} 件
                    <template v-if="tradeResults[slot.slotName].diagnostics.uniqueScreenedCount">
                      · 本地暗金预筛 {{ tradeResults[slot.slotName].diagnostics.uniqueScreenedCount }} 件
                    </template>
                    <el-tag
                      v-if="tradeResults[slot.slotName].diagnostics.fallbackTriggered"
                      size="small"
                      type="warning"
                      effect="plain"
                      class="diag-inline-tag"
                    >
                      已触发自动放宽兜底
                    </el-tag>
                  </span>
                </div>
                <div v-if="tradeResults[slot.slotName].diagnostics.violationSummary?.length" class="diag-row">
                  <span class="diag-label">主要拦截：</span>
                  <div class="diag-routes">
                    <span
                      v-for="v in tradeResults[slot.slotName].diagnostics.violationSummary.slice(0, 6)"
                      :key="v.code"
                      class="diag-violation-chip"
                    >
                      {{ v.label }} ×{{ v.count }}
                    </span>
                  </div>
                </div>
              </div>

              <div v-if="!tradeResults[slot.slotName].recommended.length" class="empty-mini">
                <template v-if="tradeResults[slot.slotName].skippedCount && !tradeResults[slot.slotName].intercepted.length && tradeResults[slot.slotName].skipReasons?.length">
                  拉取的挂单均未能完成转换或试算（{{ tradeResults[slot.slotName].skipReasons.join('；') }}）。
                </template>
                <template v-else>
                  当前预算、必留词缀与硬约束下暂未找到比现有装备更优的在售方案；可尝试放宽保留词缀下限、提高预算或勾选“显示被拦截的潜在好胚子”。
                </template>
              </div>

              <template v-else>
                <div
                  v-for="(card, idx) in visibleTradeCards(slot.slotName)"
                  :key="card.id"
                  class="upgrade-card"
                  :class="{ selected: store.selectedIds.has(card.id), 'alt-card': idx > 0, 'tradeoff-card': isSoftTradeoff(card) }"
                >
                  <div class="card-main">
                    <div class="card-title-row">
                      <el-checkbox :model-value="store.selectedIds.has(card.id)" @change="() => store.toggleSelectCard(card)" />
                      <el-tag v-if="idx === 0" size="small" type="success" effect="plain">首选</el-tag>
                      <el-tag v-else size="small" type="info" effect="plain">备选</el-tag>
                      <el-tag
                        size="small"
                        :type="sourceKindTagType(card.sourceKind)"
                        effect="plain"
                      >
                        {{ sourceKindLabel(card.sourceKind) }}
                      </el-tag>
                      <el-tag size="small" type="warning">{{ card.priceText }}</el-tag>
                      <el-tooltip
                        v-if="card.valuePerDivine != null"
                        content="主列表严格按预算内最高真实提升排序，性价比仅作参考"
                        placement="top"
                      >
                        <el-tag size="small" type="success" effect="plain">
                          性价比 {{ card.valuePerDivine }}/D
                        </el-tag>
                      </el-tooltip>
                      <el-tag v-if="card.instantBuyout" size="small" type="primary" effect="plain">一口价</el-tag>
                      <strong>{{ card.title }}</strong>
                    </div>
                    <div v-if="card.craftingSteps?.length" class="craft-steps-row">
                      <span class="craft-steps-caption">推荐改造：</span>
                      <span
                        v-for="(step, sIdx) in card.craftingSteps"
                        :key="sIdx"
                        class="craft-step-pill"
                        :class="craftStepClass(step.type)"
                      >
                        {{ step.label }}
                      </span>
                    </div>
                    <div class="item-mods">
                      <span v-for="(m, mIdx) in (card.mods || []).slice(0, 6)" :key="mIdx" class="mod-chip">{{ m }}</span>
                    </div>
                    <div v-if="card.warnings?.length" :class="isSoftTradeoff(card) ? 'warn-tradeoff' : 'warn-line'">
                      ⚠ {{ card.warnings.join('；') }}
                    </div>
                  </div>
                  <div class="card-right-col">
                    <div class="card-metrics">
                      <span class="delta-pill" :class="deltaClass(card.delta?.dpsPct)">DPS {{ fmtPct(card.delta?.dpsPct) }}</span>
                      <span class="delta-pill" :class="deltaClass(card.delta?.ehpPct)">EHP {{ fmtPct(card.delta?.ehpPct) }}</span>
                    </div>
                    <el-button
                      v-if="canTravelToHideout(card)"
                      size="small"
                      type="primary"
                      :plain="idx > 0"
                      :loading="isTravellingCard(card)"
                      :disabled="Boolean(travellingCardId) && !isTravellingCard(card)"
                      @click="travelToHideout(card)"
                    >
                      前往藏身处
                    </el-button>
                  </div>
                </div>
                <div v-if="tradeResults[slot.slotName].recommended.length > 1" class="alt-toggle-row">
                  <el-button link size="small" type="primary" @click="toggleGroup(`trade:${slot.slotName}`)">
                    {{ isExpanded(`trade:${slot.slotName}`)
                      ? `收起其余 ${Math.min(tradeResults[slot.slotName].recommended.length - 1, 5)} 件备选挂单 ▲`
                      : `展开其余 ${Math.min(tradeResults[slot.slotName].recommended.length - 1, 5)} 件备选挂单 ▼` }}
                  </el-button>
                </div>
              </template>

              <!-- 被硬约束拦截的潜在好胚子 -->
              <template v-if="showIntercepted && tradeResults[slot.slotName].intercepted.length">
                <div class="intercepted-title">被硬约束拦截的潜在好胚子（需其他部位/工艺台补齐缺口）</div>
                <div v-for="card in tradeResults[slot.slotName].intercepted.slice(0, 4)" :key="card.id" class="upgrade-card intercepted" :class="{ selected: store.selectedIds.has(card.id) }">
                  <div class="card-main">
                    <div class="card-title-row">
                      <el-checkbox :model-value="store.selectedIds.has(card.id)" @change="() => store.toggleSelectCard(card)" />
                      <el-tag size="small" type="danger" effect="plain">已拦截</el-tag>
                      <el-tag
                        v-if="card.sourceKind"
                        size="small"
                        :type="sourceKindTagType(card.sourceKind)"
                        effect="plain"
                      >
                        {{ sourceKindLabel(card.sourceKind) }}
                      </el-tag>
                      <el-tag size="small" type="warning">{{ card.priceText }}</el-tag>
                      <strong>{{ card.title }}</strong>
                    </div>
                    <div v-if="card.craftingSteps?.length" class="craft-steps-row">
                      <span class="craft-steps-caption">已模拟改造：</span>
                      <span
                        v-for="(step, sIdx) in card.craftingSteps"
                        :key="sIdx"
                        class="craft-step-pill"
                        :class="craftStepClass(step.type)"
                      >
                        {{ step.label }}
                      </span>
                    </div>
                    <div class="violation-line">
                      拦截原因：{{ card.violations.map(v => v.message).join('；') }}
                    </div>
                  </div>
                  <div class="card-right-col">
                    <div class="card-metrics">
                      <span class="delta-pill" :class="deltaClass(card.delta?.dpsPct)">DPS {{ fmtPct(card.delta?.dpsPct) }}</span>
                      <span class="delta-pill" :class="deltaClass(card.delta?.ehpPct)">EHP {{ fmtPct(card.delta?.ehpPct) }}</span>
                    </div>
                    <el-button
                      v-if="canTravelToHideout(card)"
                      size="small"
                      type="primary"
                      plain
                      :loading="isTravellingCard(card)"
                      :disabled="Boolean(travellingCardId) && !isTravellingCard(card)"
                      @click="travelToHideout(card)"
                    >
                      前往藏身处
                    </el-button>
                  </div>
                </div>
              </template>
            </div>
          </div>
        </div>
      </el-tab-pane>

      <!-- 3. 宝石与辅助（按孔位合并） -->
      <el-tab-pane :label="`宝石与辅助 (${gemGroups.length})`" name="gems">
        <div v-if="!gemGroups.length" class="empty-tip">当前各启用技能组宝石已接近最优，未检测到显著提升的宝石升级或辅助替换。</div>
        <div v-else class="card-list">
          <div v-for="group in gemGroups" :key="group.groupKey" class="group-shell">
            <div class="upgrade-card" :class="{ selected: store.selectedIds.has(group.primary.id), intercepted: !group.primary.passed }">
              <div class="card-main">
                <div class="card-title-row">
                  <el-checkbox :model-value="store.selectedIds.has(group.primary.id)" @change="() => store.toggleSelectCard(group.primary)" />
                  <el-tag size="small" :type="gemTagType(group.primary.subType)" effect="plain">
                    {{ gemTagLabel(group.primary.subType) }}
                  </el-tag>
                  <el-tag
                    v-if="group.primary.isMainGroup === false"
                    size="small"
                    type="info"
                    effect="plain"
                  >
                    {{ group.primary.groupLabel ? `辅助组 · ${group.primary.groupLabel}` : '非主技能组' }}
                  </el-tag>
                  <strong>{{ group.primary.title }}</strong>
                </div>
                <p class="card-sub">{{ group.primary.subtitle }}</p>
                <div v-if="group.primary.warnings?.length" class="warn-line">⚠ {{ group.primary.warnings.join('；') }}</div>
                <div v-if="group.primary.violations?.length" class="violation-line">约束提示：{{ group.primary.violations.map(v => v.message).join('；') }}</div>
                <div v-if="group.alternatives.length" class="alt-toggle-row">
                  <el-button link size="small" type="primary" @click="toggleGroup(`gem:${group.groupKey}`)">
                    {{ isExpanded(`gem:${group.groupKey}`) ? `收起同孔位其余 ${group.alternatives.length} 个次级方案 ▲` : `展开同孔位其余 ${group.alternatives.length} 个次级方案 ▼` }}
                  </el-button>
                </div>
              </div>
              <div class="card-metrics">
                <span class="delta-pill" :class="deltaClass(group.primary.delta?.dpsPct)">DPS {{ fmtPct(group.primary.delta?.dpsPct) }}</span>
                <span class="delta-pill" :class="deltaClass(group.primary.delta?.ehpPct)">EHP {{ fmtPct(group.primary.delta?.ehpPct) }}</span>
              </div>
            </div>

            <div v-if="group.alternatives.length && isExpanded(`gem:${group.groupKey}`)" class="alt-list">
              <div
                v-for="alt in group.alternatives"
                :key="alt.id"
                class="upgrade-card alt-card"
                :class="{ selected: store.selectedIds.has(alt.id), intercepted: !alt.passed }"
              >
                <div class="card-main">
                  <div class="card-title-row">
                    <el-checkbox :model-value="store.selectedIds.has(alt.id)" @change="() => store.toggleSelectCard(alt)" />
                    <el-tag size="small" type="info" effect="plain">备选</el-tag>
                    <el-tag
                      v-if="alt.isMainGroup === false"
                      size="small"
                      type="info"
                      effect="plain"
                    >
                      {{ alt.groupLabel ? `辅助组 · ${alt.groupLabel}` : '非主技能组' }}
                    </el-tag>
                    <strong>{{ alt.title }}</strong>
                  </div>
                  <p class="card-sub">{{ alt.subtitle }}</p>
                  <div v-if="alt.warnings?.length" class="warn-line">⚠ {{ alt.warnings.join('；') }}</div>
                  <div v-if="alt.violations?.length" class="violation-line">约束提示：{{ alt.violations.map(v => v.message).join('；') }}</div>
                </div>
                <div class="card-metrics">
                  <span class="delta-pill" :class="deltaClass(alt.delta?.dpsPct)">DPS {{ fmtPct(alt.delta?.dpsPct) }}</span>
                  <span class="delta-pill" :class="deltaClass(alt.delta?.ehpPct)">EHP {{ fmtPct(alt.delta?.ehpPct) }}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </el-tab-pane>

      <!-- 4. 天赋与涂油（涂油合并为 1 主推 + 展开；天赋按目标加点合并） -->
      <el-tab-pane :label="`天赋与涂油 (${(anointGroup ? 1 : 0) + passiveGroups.length})`" name="tree">
        <h3 class="sub-heading">
          项链涂油全量试算
          <span class="sub-note">（当前涂油：{{ currentAnoint || '无' }}）</span>
        </h3>
        <div v-if="!anointGroup" class="empty-mini mb-16">当前涂油已较优或未装备项链。</div>
        <div v-else class="group-shell mb-16">
          <div class="upgrade-card" :class="{ selected: store.selectedIds.has(anointGroup.primary.id), intercepted: !anointGroup.primary.passed }">
            <div class="card-main">
              <div class="card-title-row">
                <el-checkbox :model-value="store.selectedIds.has(anointGroup.primary.id)" @change="() => store.toggleSelectCard(anointGroup.primary)" />
                <el-tag size="small" type="success" effect="plain">最优涂油</el-tag>
                <el-tag
                  v-if="anointGroup.primary.oilCostLabel"
                  size="small"
                  :type="oilCostTagType(anointGroup.primary.oilCostTier)"
                  effect="plain"
                >
                  {{ anointGroup.primary.oilCostLabel }}
                </el-tag>
                <strong>{{ anointGroup.primary.title }}</strong>
              </div>
              <p class="card-sub">{{ anointGroup.primary.subtitle }}</p>
              <div v-if="anointGroup.primary.stats?.length" class="item-mods">
                <span v-for="(s, idx) in anointGroup.primary.stats" :key="idx" class="mod-chip">{{ s }}</span>
              </div>
              <div v-if="anointGroup.primary.warnings?.length" class="warn-line">⚠ {{ anointGroup.primary.warnings.join('；') }}</div>
              <div v-if="anointGroup.primary.violations?.length" class="violation-line">约束提示：{{ anointGroup.primary.violations.map(v => v.message).join('；') }}</div>
              <div v-if="anointGroup.alternatives.length" class="alt-toggle-row">
                <el-button link size="small" type="primary" @click="toggleGroup('tree:anoint')">
                  {{ isExpanded('tree:anoint') ? `收起其余 ${anointGroup.alternatives.length} 个次级涂油方案 ▲` : `展开其余 ${anointGroup.alternatives.length} 个次级涂油方案 ▼` }}
                </el-button>
              </div>
            </div>
            <div class="card-metrics">
              <span class="delta-pill" :class="deltaClass(anointGroup.primary.delta?.dpsPct)">DPS {{ fmtPct(anointGroup.primary.delta?.dpsPct) }}</span>
              <span class="delta-pill" :class="deltaClass(anointGroup.primary.delta?.ehpPct)">EHP {{ fmtPct(anointGroup.primary.delta?.ehpPct) }}</span>
            </div>
          </div>

          <div v-if="anointGroup.alternatives.length && isExpanded('tree:anoint')" class="alt-list">
            <div
              v-for="alt in anointGroup.alternatives"
              :key="alt.id"
              class="upgrade-card alt-card"
              :class="{ selected: store.selectedIds.has(alt.id), intercepted: !alt.passed }"
            >
              <div class="card-main">
                <div class="card-title-row">
                  <el-checkbox :model-value="store.selectedIds.has(alt.id)" @change="() => store.toggleSelectCard(alt)" />
                  <el-tag size="small" type="info" effect="plain">备选</el-tag>
                  <el-tag
                    v-if="alt.oilCostLabel"
                    size="small"
                    :type="oilCostTagType(alt.oilCostTier)"
                    effect="plain"
                  >
                    {{ alt.oilCostLabel }}
                  </el-tag>
                  <strong>{{ alt.title }}</strong>
                </div>
                <p class="card-sub">{{ alt.subtitle }}</p>
                <div v-if="alt.stats?.length" class="item-mods">
                  <span v-for="(s, idx) in alt.stats" :key="idx" class="mod-chip">{{ s }}</span>
                </div>
                <div v-if="alt.warnings?.length" class="warn-line">⚠ {{ alt.warnings.join('；') }}</div>
                <div v-if="alt.violations?.length" class="violation-line">约束提示：{{ alt.violations.map(v => v.message).join('；') }}</div>
              </div>
              <div class="card-metrics">
                <span class="delta-pill" :class="deltaClass(alt.delta?.dpsPct)">DPS {{ fmtPct(alt.delta?.dpsPct) }}</span>
                <span class="delta-pill" :class="deltaClass(alt.delta?.ehpPct)">EHP {{ fmtPct(alt.delta?.ehpPct) }}</span>
              </div>
            </div>
          </div>
        </div>

        <h3 class="sub-heading">
          {{ isMaxLevel ? '天赋树深度优化（专精切换 / 改点 / 分支重组，已满 100 级不再推荐升级加点）' : '天赋树深度优化（专精切换 / 多步寻路 / 分支重组，按目标合并）' }}
        </h3>
        <div v-if="!passiveGroups.length" class="empty-mini">
          {{ isMaxLevel ? '当前角色已达 100 级满级，暂未发现明显高收益的专精切换或可替换天赋分支。' : '暂未发现明显高收益的专精切换、多步大点或可替换分支。' }}
        </div>
        <div v-else class="card-list">
          <div v-for="group in passiveGroups" :key="group.groupKey" class="group-shell">
            <div
              class="upgrade-card"
              :class="{
                selected: store.selectedIds.has(group.primary.id),
                intercepted: !group.primary.passed,
                'tradeoff-card': isSoftTradeoff(group.primary)
              }"
            >
              <div class="card-main">
                <div class="card-title-row">
                  <el-checkbox :model-value="store.selectedIds.has(group.primary.id)" @change="() => store.toggleSelectCard(group.primary)" />
                  <el-tag size="small" :type="passiveSubTypeTagType(group.primary)" effect="plain">
                    {{ passiveSubTypeLabel(group.primary) }}
                  </el-tag>
                  <el-tag v-if="isSoftTradeoff(group.primary)" size="small" type="warning" effect="dark">机制权衡</el-tag>
                  <strong>{{ group.primary.title }}</strong>
                </div>
                <p class="card-sub">{{ group.primary.subtitle }}</p>
                <div v-if="group.primary.warnings?.length" :class="isSoftTradeoff(group.primary) ? 'warn-tradeoff' : 'warn-line'">
                  ⚠ {{ group.primary.warnings.join('；') }}
                </div>
                <div v-if="group.primary.violations?.length" class="violation-line">
                  约束提示：{{ group.primary.violations.map(v => v.message).join('；') }}
                </div>
                <div v-if="group.alternatives.length" class="alt-toggle-row">
                  <el-button link size="small" type="primary" @click="toggleGroup(`pas:${group.groupKey}`)">
                    {{ isExpanded(`pas:${group.groupKey}`) ? `收起同目标其余 ${group.alternatives.length} 种方案 ▲` : `展开同目标其余 ${group.alternatives.length} 种方案 ▼` }}
                  </el-button>
                </div>
              </div>
              <div class="card-right-col">
                <div class="card-metrics">
                  <span class="delta-pill" :class="deltaClass(group.primary.delta?.dpsPct)">DPS {{ fmtPct(group.primary.delta?.dpsPct) }}</span>
                  <span class="delta-pill" :class="deltaClass(group.primary.delta?.ehpPct)">EHP {{ fmtPct(group.primary.delta?.ehpPct) }}</span>
                </div>
                <el-button
                  v-if="canLocatePassive(group.primary)"
                  size="small"
                  type="primary"
                  plain
                  @click="openPassiveLocator(group.primary)"
                >
                  查看位置
                </el-button>
              </div>
            </div>

            <div v-if="group.alternatives.length && isExpanded(`pas:${group.groupKey}`)" class="alt-list">
              <div
                v-for="alt in group.alternatives"
                :key="alt.id"
                class="upgrade-card alt-card"
                :class="{
                  selected: store.selectedIds.has(alt.id),
                  intercepted: !alt.passed,
                  'tradeoff-card': isSoftTradeoff(alt)
                }"
              >
                <div class="card-main">
                  <div class="card-title-row">
                    <el-checkbox :model-value="store.selectedIds.has(alt.id)" @change="() => store.toggleSelectCard(alt)" />
                    <el-tag size="small" :type="passiveSubTypeTagType(alt)" effect="plain">
                      {{ passiveSubTypeLabel(alt) }}
                    </el-tag>
                    <el-tag v-if="isSoftTradeoff(alt)" size="small" type="warning" effect="dark">机制权衡</el-tag>
                    <strong>{{ alt.title }}</strong>
                  </div>
                  <p class="card-sub">{{ alt.subtitle }}</p>
                  <div v-if="alt.warnings?.length" :class="isSoftTradeoff(alt) ? 'warn-tradeoff' : 'warn-line'">
                    ⚠ {{ alt.warnings.join('；') }}
                  </div>
                  <div v-if="alt.violations?.length" class="violation-line">
                    约束提示：{{ alt.violations.map(v => v.message).join('；') }}
                  </div>
                </div>
                <div class="card-right-col">
                  <div class="card-metrics">
                    <span class="delta-pill" :class="deltaClass(alt.delta?.dpsPct)">DPS {{ fmtPct(alt.delta?.dpsPct) }}</span>
                    <span class="delta-pill" :class="deltaClass(alt.delta?.ehpPct)">EHP {{ fmtPct(alt.delta?.ehpPct) }}</span>
                  </div>
                  <el-button
                    v-if="canLocatePassive(alt)"
                    size="small"
                    link
                    type="primary"
                    @click="openPassiveLocator(alt)"
                  >
                    查看位置
                  </el-button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </el-tab-pane>

      <!-- 5. 参考 PoB 抄作业差距 -->
      <el-tab-pane v-if="referenceDiff" :label="`参考 PoB 抄作业 (${referenceDiff.items.length})`" name="reference">
        <div class="ref-banner">
          <span>
            参考目标：Lv.{{ referenceDiff.referenceSummary.level }} {{ referenceDiff.referenceSummary.ascendClassNameZh || referenceDiff.referenceSummary.classNameZh || referenceDiff.referenceSummary.ascendClassName || referenceDiff.referenceSummary.className }}
            （{{ referenceDiff.referenceSummary.mainSkillNameZh || referenceDiff.referenceSummary.mainSkillName }}）
          </span>
          <span>
            整体差距：DPS {{ fmtPct(referenceDiff.dpsGapPct) }} · EHP {{ fmtPct(referenceDiff.ehpGapPct) }}
          </span>
        </div>
        <div v-if="!referenceDiff.items.length" class="empty-tip">当前装备、药剂、珠宝、涂油、主技能宝石与天赋和参考 PoB 基本一致。</div>
        <div v-else class="card-list">
          <div
            v-for="card in referenceDiff.items"
            :key="card.id"
            class="upgrade-card"
            :class="{
              selected: store.selectedIds.has(card.id),
              intercepted: !card.passed,
              'tradeoff-card': isSoftTradeoff(card)
            }"
          >
            <div class="card-main">
              <div class="card-title-row">
                <el-checkbox
                  v-if="card.patch"
                  :model-value="store.selectedIds.has(card.id)"
                  @change="() => store.toggleSelectCard(card)"
                />
                <el-tag v-else size="small" type="info" effect="plain">仅供参考</el-tag>
                <el-tag size="small" :type="referenceSubTypeTagType(card)" effect="plain">
                  {{ referenceSubTypeLabel(card) }}
                </el-tag>
                <strong>{{ card.title }}</strong>
              </div>
              <p class="card-sub">{{ card.subtitle }}</p>
              <div v-if="card.subType === 'supportSet' && (card.addedSupports?.length || card.removedSupports?.length)" class="item-mods">
                <span v-for="(s, idx) in card.addedSupports || []" :key="`add-${idx}`" class="mod-chip mod-chip-add">+ {{ s }}</span>
                <span v-for="(s, idx) in card.removedSupports || []" :key="`rem-${idx}`" class="mod-chip mod-chip-remove">- {{ s }}</span>
              </div>
              <div v-else-if="card.subType === 'passiveDiff' && card.passiveEntries?.length" class="item-mods">
                <el-tooltip
                  v-for="(entry, idx) in card.passiveEntries.slice(0, 8)"
                  :key="entry.id || entry.effectId || idx"
                  :content="(entry.statsZh || []).join('；') || entry.nameEn || entry.nameZh"
                  placement="top"
                >
                  <span class="mod-chip cursor-help">{{ entry.nameZh }}</span>
                </el-tooltip>
              </div>
              <div v-else-if="card.mods?.length" class="item-mods">
                <span v-for="(m, idx) in card.mods.slice(0, 4)" :key="idx" class="mod-chip">{{ m }}</span>
              </div>
              <div v-if="card.violations?.length" class="violation-line">
                单件替换缺口：{{ card.violations.map(v => v.message).join('；') }}
              </div>
              <div v-if="card.repairabilityTips?.length" class="repair-line">
                可修复提示：{{ card.repairabilityTips.join('；') }}
              </div>
              <div v-if="card.warnings?.length" :class="isSoftTradeoff(card) ? 'warn-tradeoff' : 'warn-line'">
                ⚠ {{ card.warnings.join('；') }}
              </div>
            </div>
            <div class="card-metrics">
              <template v-if="isInfoOnlyCard(card)">
                <span class="delta-pill neu">差异参考</span>
              </template>
              <template v-else>
                <span class="delta-pill" :class="deltaClass(card.delta?.dpsPct)">DPS {{ fmtPct(card.delta?.dpsPct) }}</span>
                <span class="delta-pill" :class="deltaClass(card.delta?.ehpPct)">EHP {{ fmtPct(card.delta?.ehpPct) }}</span>
              </template>
            </div>
          </div>
        </div>
      </el-tab-pane>
    </el-tabs>

    <PassiveTreeLocatorDialog
      v-model:visible="locatorVisible"
      :card="locatorCard"
      :tree-map="passiveTreeMap"
    />
  </section>
</template>

<script setup>
import { computed, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { electronApi } from '@/api/electron.js'
import { filterPassiveCardsForLevel, groupRecommendations, isMaxLevelCharacter, slotLabel } from '../../../shared/pobAdvisor.js'
import { usePobAdvisorStore } from './advisorStore.js'
import PassiveTreeLocatorDialog from './PassiveTreeLocatorDialog.vue'

const store = usePobAdvisorStore()
const activeTab = ref('overview')
const showIntercepted = ref(false)
const expandedGroups = reactive({})
const locatorVisible = ref(false)
const locatorCard = ref(null)
const travellingCardId = ref('')

const report = computed(() => store.report)
const characterLevel = computed(() => report.value?.snapshot?.summary?.level)
const isMaxLevel = computed(() => isMaxLevelCharacter(characterLevel.value))
const overviewGroups = computed(() => groupRecommendations(filterPassiveCardsForLevel(report.value?.overview || [], characterLevel.value)))
const slotWeights = computed(() => report.value?.localOptimizations?.slotWeights || [])
const gemGroups = computed(() => groupRecommendations(report.value?.localOptimizations?.gems || []))
const currentAnoint = computed(() => report.value?.localOptimizations?.anoints?.currentAnoint || '')
const anointGroup = computed(() => groupRecommendations(report.value?.localOptimizations?.anoints?.items || [])[0] || null)
const passiveGroups = computed(() => groupRecommendations(filterPassiveCardsForLevel(report.value?.localOptimizations?.passives?.items || [], characterLevel.value)))
const passiveTreeMap = computed(() => report.value?.localOptimizations?.passives?.treeMap || null)
const referenceDiff = computed(() => report.value?.referenceDiff || null)
const tradeResults = computed(() => report.value?.tradeResultsBySlot || {})

function canLocatePassive(card) {
  if (!card || card.category !== 'passive') return false
  const hasNodes = Boolean(
    card.patch?.removeNodeIds?.length ||
    card.patch?.addNodeIds?.length ||
    (card.patch?.type === 'setMastery' && (card.patch.nodeId != null || card.nodeId != null))
  )
  return hasNodes && Boolean(passiveTreeMap.value?.nodes?.length)
}

function openPassiveLocator(card) {
  if (!card) return
  if (card.patch?.type === 'setMastery' && !card.patch?.addNodeIds?.length) {
    const masteryId = card.patch.nodeId ?? card.nodeId
    locatorCard.value = masteryId != null
      ? { ...card, patch: { ...card.patch, addNodeIds: [masteryId] } }
      : card
  } else {
    locatorCard.value = card
  }
  locatorVisible.value = true
}

function toggleGroup(key) {
  expandedGroups[key] = !expandedGroups[key]
}

function isExpanded(key) {
  return Boolean(expandedGroups[key])
}

function visibleTradeCards(slotName) {
  const list = tradeResults.value?.[slotName]?.recommended || []
  return isExpanded(`trade:${slotName}`) ? list.slice(0, 6) : list.slice(0, 1)
}

function resolveSlotGap(slot) {
  return slot?.slotGap || tradeResults.value?.[slot?.slotName]?.slotGap || null
}

function slotGapItems(slot) {
  const gap = resolveSlotGap(slot)
  if (!gap || typeof gap !== 'object') return []
  const items = []
  const totalEle = Number(gap.totalEleResGap) > 0
    ? Number(gap.totalEleResGap)
    : (Math.max(0, Number(gap.fireResGap) || 0) + Math.max(0, Number(gap.coldResGap) || 0) + Math.max(0, Number(gap.lightningResGap) || 0))
  if (totalEle >= 1) items.push(`元素总抗 ${Math.round(totalEle)}%`)
  if (Number(gap.chaosResGap) >= 1) items.push(`混沌抗 ${Math.round(gap.chaosResGap)}%`)
  if (Number(gap.suppressionGap) >= 1) items.push(`法压 ${Math.round(gap.suppressionGap)}%`)
  if (Number(gap.hitChanceGap) >= 0.5) items.push(`命中 ${Number(gap.hitChanceGap).toFixed(1).replace(/\.0$/, '')}%`)
  if (Number(gap.strGap) >= 1) items.push(`力量 ${Math.round(gap.strGap)}`)
  if (Number(gap.dexGap) >= 1) items.push(`敏捷 ${Math.round(gap.dexGap)}`)
  if (Number(gap.intGap) >= 1) items.push(`智慧 ${Math.round(gap.intGap)}`)
  if (Number(gap.manaReservationGap) >= 1) items.push(`魔力保留 ${Math.round(gap.manaReservationGap)}`)
  return items
}

function isSoftTradeoff(card) {
  return Boolean(card?.isTradeoff || Number(card?.mechanicPenalty) > 0)
}

function isInfoOnlyCard(card) {
  if (!card || card.patch) return false
  const dps = Math.abs(Number(card.delta?.dpsPct) || 0)
  const ehp = Math.abs(Number(card.delta?.ehpPct) || 0)
  return dps < 0.05 && ehp < 0.05
}

function sourceKindLabel(sourceKind) {
  if (sourceKind === 'unique') return '暗金替换'
  if (sourceKind === 'unique_upgrade') return '同款高Roll/瓦尔'
  return '黄装'
}

function sourceKindTagType(sourceKind) {
  if (sourceKind === 'unique') return 'warning'
  if (sourceKind === 'unique_upgrade') return 'primary'
  return 'info'
}

function craftStepClass(type) {
  if (type === 'harvest') return 'step-harvest'
  if (type === 'bench') return 'step-bench'
  if (type === 'eldritch') return 'step-eldritch'
  return 'step-default'
}

function passiveSubTypeLabel(card) {
  const st = card?.subType
  if (st === 'mastery') return '专精切换 · 0点'
  if (st === 'branchSwap') {
    const freed = Number(card?.pointsFreed) || (card?.patch?.removeNodeIds?.length || 2)
    return `分支重组 · 退${freed}点`
  }
  if (st === 'swap') return '1换1改点'
  if (st === 'multiNext') {
    const cost = Number(card?.pointCost) || (card?.patch?.addNodeIds?.length || 2)
    return `多步加点 · 需${cost}点`
  }
  return '下一点加点'
}

function passiveSubTypeTagType(card) {
  const st = card?.subType
  if (st === 'mastery') return 'warning'
  if (st === 'branchSwap' || st === 'swap') return 'primary'
  if (st === 'multiNext') return 'success'
  return 'info'
}

function oilCostTagType(tier) {
  if (tier === 'low') return 'success'
  if (tier === 'mid') return 'warning'
  if (tier === 'high') return 'danger'
  return 'info'
}

function referenceSubTypeLabel(card) {
  const st = card?.subType
  if (st === 'slot') return '装备借装'
  if (st === 'flask') return '药剂抄作业'
  if (st === 'jewel') return card?.isCluster ? '星团珠宝' : '珠宝抄作业'
  if (st === 'supportSet') return '主技能辅助组合'
  if (st === 'anoint') return '涂油抄作业'
  if (st === 'gem') return '宝石升级'
  if (st === 'passiveDiff') {
    if (card?.passiveDiffKind === 'keystone') return '基石差异'
    if (card?.passiveDiffKind === 'mastery') return '专精差异'
    return '大点差异'
  }
  return '单件借装试算'
}

function referenceSubTypeTagType(card) {
  const st = card?.subType
  if (st === 'slot') return 'warning'
  if (st === 'flask' || st === 'anoint' || st === 'gem') return 'success'
  if (st === 'jewel' || st === 'supportSet') return 'primary'
  return 'info'
}

function categoryTagType(cat) {
  if (cat === 'trade') return 'warning'
  if (cat === 'gem') return 'success'
  if (cat === 'anoint') return 'success'
  if (cat === 'passive') return 'primary'
  return 'info'
}

function retainedListForSlot(slot) {
  return store.getEffectiveRetainedMods(slot)
}

function isModRetained(slot, modKey) {
  return retainedListForSlot(slot).some(item => item.modKey === modKey)
}

function getRetainedMin(slot, modKey) {
  const found = retainedListForSlot(slot).find(item => item.modKey === modKey)
  return found && found.min != null ? found.min : ''
}

function onRetainedMinInput(slot, modKey, event) {
  const raw = event?.target?.value ?? ''
  store.setRetainedModMin(slot, modKey, raw)
}

function hasRecommendedRetain(slot) {
  return (slot?.currentMods || []).some(m => m.queryable && m.recommendedRetain)
}

function sortedCurrentMods(slot) {
  const list = [...(slot?.currentMods || [])]
  // Keep queryable & recommended core mods first, non-eldritch explicit before eldritch/unqueryable
  return list.sort((a, b) => {
    if (Boolean(b.queryable) !== Boolean(a.queryable)) return Number(b.queryable) - Number(a.queryable)
    if (Boolean(b.recommendedRetain) !== Boolean(a.recommendedRetain)) return Number(b.recommendedRetain) - Number(a.recommendedRetain)
    if (Boolean(a.isEldritch) !== Boolean(b.isEldritch)) return Number(a.isEldritch) - Number(b.isEldritch)
    if (Boolean(a.synthetic) !== Boolean(b.synthetic)) return Number(a.synthetic) - Number(b.synthetic)
    return 0
  })
}

function modSourceBadge(mod) {
  if (mod.synthetic) return '推荐'
  if (mod.isEldritch) return '异界'
  if (mod.sourceType === 'implicit') return '隐式'
  if (mod.sourceType === 'fractured') return '分裂'
  if (mod.sourceType === 'crafted') return '工艺'
  if (mod.sourceType === 'enchant') return '附魔'
  return ''
}

function serializeRetainedSignature(list = []) {
  return [...list]
    .map(item => `${item.modKey}:${item.min ?? ''}`)
    .sort()
    .join('|')
}

function isRetainedDirty(slot) {
  const result = tradeResults.value?.[slot.slotName]
  if (!result) return false
  const currentSig = serializeRetainedSignature(retainedListForSlot(slot))
  const lastSig = serializeRetainedSignature(result.retainedMods || [])
  return currentSig !== lastSig
}

function categoryLabel(cat) {
  const map = { gem: '宝石', anoint: '涂油', passive: '天赋', reference: '抄作业', trade: '市集装备' }
  return map[cat] || cat
}

function gemTagType(subType) {
  if (subType === 'replaceSupport') return 'warning'
  if (subType === 'awakened') return 'primary'
  return 'success'
}

function gemTagLabel(subType) {
  if (subType === 'replaceSupport') return '辅助替换'
  if (subType === 'awakened') return '强辅升级'
  return '等级/品质'
}

function fmtPct(val) {
  const n = Number(val) || 0
  return `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`
}

function deltaClass(val) {
  const n = Number(val) || 0
  if (n > 0.2) return 'pos'
  if (n < -0.2) return 'neg'
  return 'neu'
}

function cardTravelKey(card) {
  if (!card) return ''
  return String(card.id || `${card.queryId || ''}:${card.listingId || ''}`)
}

function canTravelToHideout(card) {
  return Boolean(card && (card.hideoutToken || (card.queryId && card.listingId)))
}

function isTravellingCard(card) {
  const key = cardTravelKey(card)
  return Boolean(key && travellingCardId.value === key)
}

async function travelToHideout(card) {
  if (!canTravelToHideout(card) || travellingCardId.value) return
  travellingCardId.value = cardTravelKey(card)
  try {
    const res = await electronApi.pobAdvisor.travelToHideout({
      hideoutToken: card.hideoutToken || '',
      queryId: card.queryId || '',
      listingId: card.listingId || ''
    })
    if (res?.success) {
      ElMessage.success('已发送前往卖家藏身处指令，请切回游戏查看')
    } else {
      ElMessage.error(res?.error?.message || '前往藏身处失败，请确认游戏在线并已登录官方市集')
    }
  } catch (err) {
    ElMessage.error(err?.message || '前往藏身处失败，请确认游戏在线并已登录官方市集')
  } finally {
    travellingCardId.value = ''
  }
}

async function openTrade(url) {
  if (!url) return
  await electronApi.pobAdvisor.openTradeUrl(url)
}
</script>

<style scoped lang="less">
.rec-section {
  margin-top: 18px;
  padding: 18px 22px 24px;
  border: 1px solid var(--border-base);
  border-radius: 10px;
  background: var(--bg-primary);
}
.tab-intro { margin: 0 0 12px; font-size: 12.5px; color: var(--text-secondary); }
.empty-tip, .empty-mini {
  padding: 14px;
  border-radius: 8px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  font-size: 13px;
}
.card-list { display: flex; flex-direction: column; gap: 10px; }
.group-shell { display: flex; flex-direction: column; gap: 6px; }
.upgrade-card {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 14px;
  padding: 12px 14px;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: var(--bg-secondary);
  transition: border-color 0.15s;
}
.upgrade-card.selected { border-color: var(--el-color-primary); }
.upgrade-card.intercepted { opacity: 0.85; border-style: dashed; }
.alt-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-left: 18px;
  border-left: 2px solid var(--border-base);
  margin-left: 8px;
}
.alt-card {
  background: var(--bg-primary);
  padding: 10px 12px;
}
.alt-toggle-row {
  margin-top: 4px;
}
.card-main { flex: 1; min-width: 0; }
.card-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13.5px; }
.card-sub { margin: 4px 0 0; font-size: 12.5px; color: var(--text-secondary); }
.warn-line { margin-top: 5px; font-size: 12px; color: var(--el-color-warning); }
.violation-line { margin-top: 5px; font-size: 12px; color: var(--el-color-danger); }
.card-right-col { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; flex-shrink: 0; }
.card-metrics { display: flex; gap: 6px; flex-wrap: wrap; flex-shrink: 0; }
.delta-pill {
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  background: var(--bg-primary);
  border: 1px solid var(--border-base);
}
.delta-pill.pos { color: var(--el-color-success); }
.delta-pill.neg { color: var(--el-color-danger); }
.delta-pill.neu { color: var(--text-secondary); }

.trade-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.trade-toolbar-left { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.trade-budget-control { display: inline-flex; align-items: center; gap: 6px; }
.trade-budget-label { font-size: 12px; color: var(--text-secondary); }
.trade-budget-input { width: 108px; }
.scan-status { font-size: 12.5px; color: var(--el-color-primary); }
.slots-list { display: flex; flex-direction: column; gap: 12px; }
.slot-block {
  padding: 14px;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: var(--bg-secondary);
}
.slot-header { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
.slot-info { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13.5px; }
.slot-item-name { color: var(--text-secondary); font-size: 12.5px; }
.slot-actions { display: flex; align-items: center; gap: 8px; }
.weight-tags { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
.weight-caption { font-size: 12px; color: var(--text-secondary); }
.retain-box {
  margin-top: 10px;
  padding: 9px 11px;
  border-radius: 6px;
  background: var(--bg-primary);
  border: 1px solid var(--border-base);
}
.retain-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 7px;
}
.retain-header-left {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.retain-caption {
  font-size: 12px;
  color: var(--text-secondary);
}
.retain-dirty-tip {
  font-size: 11.5px;
  color: var(--el-color-warning);
}
.retain-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.retain-mod-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.retain-mod-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 5px;
  font-size: 12px;
  line-height: 1.3;
  border: 1px solid var(--border-base);
  background: var(--bg-secondary);
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;
  transition: border-color 0.15s, background-color 0.15s, color 0.15s;
}
.retain-mod-chip:hover:not(.disabled) {
  border-color: var(--el-color-primary);
  color: var(--text-primary);
}
.retain-mod-chip.active {
  border-color: var(--el-color-warning);
  background: rgba(230, 162, 60, 0.12);
  color: var(--text-primary);
}
.retain-mod-chip.disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.retain-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border-radius: 3px;
  border: 1px solid var(--border-base);
  font-size: 10px;
  font-weight: 700;
  flex-shrink: 0;
}
.retain-mod-chip.active .retain-check {
  border-color: var(--el-color-warning);
  background: var(--el-color-warning);
  color: #111;
}
.retain-source-badge {
  font-size: 10.5px;
  padding: 0 4px;
  border-radius: 3px;
  background: var(--bg-primary);
  border: 1px solid var(--border-base);
  color: var(--text-secondary);
}
.retain-mod-text {
  word-break: break-word;
}
.retain-reason-badge {
  font-size: 10.5px;
  padding: 0 4px;
  border-radius: 3px;
  color: var(--el-color-warning);
  background: rgba(230, 162, 60, 0.14);
}
.retain-min-wrap {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: 2px;
  padding-left: 5px;
  border-left: 1px solid var(--border-base);
}
.retain-min-op {
  font-size: 11px;
  color: var(--text-secondary);
}
.retain-min-input {
  width: 48px;
  height: 20px;
  padding: 0 4px;
  border-radius: 3px;
  border: 1px solid var(--border-base);
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 11.5px;
  outline: none;
}
.retain-min-input:focus {
  border-color: var(--el-color-warning);
}
.trade-result-box {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border-base);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.trade-result-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}
.item-mods { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 6px; }
.mod-chip {
  font-size: 11.5px;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--bg-primary);
  border: 1px solid var(--border-base);
  color: var(--text-secondary);
}
.intercepted-title { margin-top: 6px; font-size: 12px; font-weight: 600; color: var(--el-color-danger); }
.sub-heading { margin: 4px 0 10px; font-size: 14px; }
.sub-note { font-weight: 400; font-size: 12.5px; color: var(--text-secondary); }
.ref-banner {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 14px;
  margin-bottom: 12px;
  border-radius: 8px;
  background: var(--bg-secondary);
  font-size: 13px;
}
.mb-12 { margin-bottom: 12px; }
.mb-16 { margin-bottom: 16px; }
.cursor-help { cursor: help; }
.card-actions-inline {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.upgrade-card.tradeoff-card {
  border-color: rgba(230, 162, 60, 0.55);
}
.warn-tradeoff {
  margin-top: 6px;
  padding: 6px 9px;
  border-radius: 6px;
  border: 1px solid rgba(230, 162, 60, 0.45);
  background: rgba(230, 162, 60, 0.1);
  color: var(--el-color-warning);
  font-size: 12px;
  line-height: 1.45;
}
.repair-line {
  margin-top: 5px;
  padding: 4px 8px;
  border-radius: 5px;
  border: 1px solid rgba(103, 194, 58, 0.35);
  background: rgba(103, 194, 58, 0.08);
  color: var(--el-color-success);
  font-size: 12px;
  line-height: 1.4;
}
.slot-gap-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 8px;
}
.slot-gap-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 5px;
  font-size: 12px;
  line-height: 1.4;
  border: 1px solid var(--border-base);
}
.slot-gap-badge.has-gap {
  color: var(--el-color-warning);
  border-color: rgba(230, 162, 60, 0.4);
  background: rgba(230, 162, 60, 0.1);
}
.slot-gap-badge.no-gap {
  color: var(--el-color-success);
  border-color: rgba(103, 194, 58, 0.35);
  background: rgba(103, 194, 58, 0.08);
}
.craft-steps-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 6px;
}
.craft-steps-caption {
  font-size: 11.5px;
  color: var(--text-secondary);
}
.craft-step-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.35;
  border: 1px solid var(--border-base);
}
.craft-step-pill.step-harvest {
  color: #34d399;
  border-color: rgba(52, 211, 153, 0.42);
  background: rgba(16, 185, 129, 0.12);
}
.craft-step-pill.step-bench {
  color: #60a5fa;
  border-color: rgba(96, 165, 250, 0.42);
  background: rgba(59, 130, 246, 0.12);
}
.craft-step-pill.step-eldritch {
  color: #c084fc;
  border-color: rgba(192, 132, 252, 0.42);
  background: rgba(168, 85, 247, 0.12);
}
.craft-step-pill.step-default {
  color: var(--text-primary);
  background: var(--bg-primary);
}
.trade-meta-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.diag-panel {
  padding: 9px 12px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--bg-primary);
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
}
.diag-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  flex-wrap: wrap;
}
.diag-label {
  color: var(--text-secondary);
  flex-shrink: 0;
  line-height: 1.5;
}
.diag-text {
  color: var(--text-primary);
  line-height: 1.5;
}
.diag-routes {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  flex: 1;
}
.diag-route-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: 4px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-base);
  color: var(--text-secondary);
  font-size: 11.5px;
}
.diag-route-link {
  padding: 0 2px;
  height: auto;
}
.diag-inline-tag {
  margin-left: 6px;
}
.diag-violation-chip {
  padding: 2px 7px;
  border-radius: 4px;
  border: 1px solid rgba(245, 108, 108, 0.35);
  background: rgba(245, 108, 108, 0.08);
  color: var(--el-color-danger);
  font-size: 11.5px;
}
.mod-chip-add {
  color: var(--el-color-success);
  border-color: rgba(103, 194, 58, 0.35);
  background: rgba(103, 194, 58, 0.08);
}
.mod-chip-remove {
  color: var(--el-color-danger);
  border-color: rgba(245, 108, 108, 0.35);
  background: rgba(245, 108, 108, 0.08);
  text-decoration: line-through;
}
</style>
