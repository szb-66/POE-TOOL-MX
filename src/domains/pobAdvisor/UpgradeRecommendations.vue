<template>
  <div v-if="report" class="advisor-body">
    <!-- ===================================================================
         第二层：最关键 3 条建议（首屏核心聚焦）
         =================================================================== -->
    <section class="top3-section">
      <div class="section-header">
        <div class="section-header-left">
          <div class="section-title">
            <el-icon class="section-title-icon"><Aim /></el-icon>
            <span>最关键 {{ topActionsHeadingCount }} 条建议</span>
          </div>
          <span class="section-sub">
            {{ store.sortMode === 'value_per_divine' ? '优先展示构筑红线，其次按每 D 性价比排序 · 勾选可组合试算' : '优先展示构筑红线，其次按 PoB 实算极限提升排序 · 勾选可组合试算' }}
          </span>
        </div>
        <div class="sort-mode-switch" aria-label="排序模式切换">
          <el-radio-group
            :model-value="store.sortMode"
            size="small"
            @update:model-value="store.setSortMode"
          >
            <el-radio-button value="max_upgrade">极限提升</el-radio-button>
            <el-radio-button value="value_per_divine">每 D 性价比</el-radio-button>
          </el-radio-group>
        </div>
      </div>

      <el-empty
        v-if="!resolvedTopActions.length"
        :image-size="48"
        class="empty-tip"
        description="当前构筑基础维度已非常完善，可展开下方「装备」分组执行市集换装试算，或导入「参考 PoB」进一步挖掘高阶提升。"
      />

      <div v-else class="top3-list">
        <div
          v-for="item in resolvedTopActions"
          :key="item.groupKey || item.id"
          class="action-card-shell"
          :class="{
            'is-critical': item.critical,
            'is-selected': item.selectable && item.activeCard && store.selectedIds.has(item.activeCard.id),
            'is-expanded': item.isMergedLevelUp && isExpanded('top:levelUp')
          }"
        >
          <div class="action-card-main">
            <div class="action-left">
              <el-checkbox
                v-if="item.selectable && item.activeCard"
                :model-value="store.selectedIds.has(item.activeCard.id)"
                class="action-checkbox"
                @change="() => store.toggleSelectCard(item.activeCard)"
              />
              <span v-else class="action-checkbox-spacer" />

              <span class="rank-badge">
                <el-icon v-if="item.critical"><Warning /></el-icon>
                <template v-else>{{ item.rank }}</template>
              </span>

              <div class="action-body">
                <div class="action-meta-line">
                  <span class="action-cat">{{ item.categoryLabel }}</span>
                  <span v-if="item.costLabel" class="action-cost">{{ item.costLabel }}</span>
                  <el-tooltip
                    v-if="!item.critical && resolveRoiInfo(item.activeCard)"
                    :content="resolveRoiInfo(item.activeCard).tooltip"
                    placement="top"
                    :show-after="180"
                  >
                    <span
                      class="roi-badge cursor-help"
                      :class="{ 'roi-badge--hot': resolveRoiInfo(item.activeCard).isHot }"
                    >
                      {{ resolveRoiInfo(item.activeCard).shortText }}
                    </span>
                  </el-tooltip>
                  <span v-if="item.isMergedLevelUp" class="levelup-count-pill">
                    共 {{ item.levelUpOptions.length }} 个加点方案
                  </span>
                  <el-button
                    v-if="item.isMergedLevelUp"
                    text
                    size="small"
                    class="levelup-toggle-btn"
                    :aria-expanded="isExpanded('top:levelUp')"
                    @click="toggleGroup('top:levelUp')"
                  >
                    <span>{{ isExpanded('top:levelUp') ? '收起备选方案' : '展开备选方案' }}</span>
                    <el-icon class="levelup-chevron" :class="{ open: isExpanded('top:levelUp') }"><ArrowDown /></el-icon>
                  </el-button>
                </div>
                <div class="action-title">{{ item.title }}</div>
                <div v-if="item.desc" class="action-desc">{{ item.desc }}</div>
                <div v-if="item.activeCard?.warnings?.length" class="action-warn">
                  {{ item.activeCard.warnings.join('；') }}
                </div>
                <div v-if="resolveSwapHealth(item.activeCard)?.riskLines?.length" class="swap-risk-list">
                  <div
                    v-for="(line, rIdx) in resolveSwapHealth(item.activeCard).riskLines"
                    :key="rIdx"
                    class="swap-risk-line"
                    :class="`tone-${line.tone}`"
                  >
                    {{ line.text }}
                  </div>
                </div>
              </div>
            </div>

            <div class="action-right">
              <div class="delta-group">
                <template v-if="item.critical">
                  <span class="delta-pill danger">红线缺口</span>
                </template>
                <template v-else-if="isInfoOnlyCard(item.activeCard)">
                  <span class="delta-pill neu">差异参考</span>
                </template>
                <template v-else>
                  <span v-if="Math.abs(item.dpsPct) >= 0.05" class="delta-pill" :class="deltaClass(item.dpsPct)">
                    DPS {{ fmtPct(item.dpsPct) }}
                  </span>
                  <span v-if="Math.abs(item.ehpPct) >= 0.05" class="delta-pill" :class="deltaClass(item.ehpPct)">
                    EHP {{ fmtPct(item.ehpPct) }}
                  </span>
                  <el-tooltip
                    v-if="resolveMinionDelta(item.activeCard)"
                    placement="top"
                    :show-after="160"
                  >
                    <template #content>
                      <div style="white-space: pre-line; line-height: 1.5; max-width: 320px;">{{ resolveMinionDelta(item.activeCard).tooltip }}</div>
                    </template>
                    <span
                      class="delta-pill swap-health-pill cursor-help"
                      :class="`tone-${resolveMinionDelta(item.activeCard).tone}`"
                    >
                      {{ resolveMinionDelta(item.activeCard).text }}
                    </span>
                  </el-tooltip>
                  <el-tooltip
                    v-if="resolveSwapHealth(item.activeCard)"
                    :content="resolveSwapHealth(item.activeCard).tooltip"
                    placement="top"
                    :show-after="160"
                  >
                    <span
                      class="delta-pill swap-health-pill cursor-help"
                      :class="`tone-${resolveSwapHealth(item.activeCard).badgeTone}`"
                    >
                      {{ resolveSwapHealth(item.activeCard).badgeText }}
                    </span>
                  </el-tooltip>
                </template>
              </div>

              <el-button
                v-if="item.critical"
                size="small"
                @click="handleCriticalAction(item)"
              >
                {{ criticalActionLabel(item) }}
              </el-button>
              <el-button
                v-else-if="canTravelToHideout(item.activeCard)"
                size="small"
                type="primary"
                plain
                :loading="isTravellingCard(item.activeCard)"
                :disabled="Boolean(travellingCardId) && !isTravellingCard(item.activeCard)"
                @click="travelToHideout(item.activeCard)"
              >
                前往藏身处
              </el-button>
              <el-button
                v-else-if="canLocatePassive(item.activeCard)"
                size="small"
                type="primary"
                plain
                @click="openPassiveLocator(item.activeCard)"
              >
                查看位置
              </el-button>
              <el-button
                v-else-if="item.selectable && item.activeCard"
                size="small"
                type="primary"
                :plain="!store.selectedIds.has(item.activeCard.id)"
                @click="store.toggleSelectCard(item.activeCard)"
              >
                {{ store.selectedIds.has(item.activeCard.id) ? '已选入试算' : '加入试算' }}
              </el-button>
            </div>
          </div>

          <div v-if="item.isMergedLevelUp && isExpanded('top:levelUp')" class="levelup-drawer">
            <div class="levelup-drawer-head">
              <span>全部备选升级加点方案（按综合收益排序，切换后将同步用于组合试算）</span>
            </div>
            <div class="levelup-option-list">
              <div
                v-for="(opt, optIdx) in item.levelUpOptions"
                :key="opt.id"
                class="levelup-option-row"
                :class="{ active: opt.id === item.activeCard?.id }"
              >
                <div class="levelup-option-left">
                  <span class="levelup-opt-index">{{ optIdx + 1 }}</span>
                  <span class="action-cost">需 {{ optionPointCost(opt) }} 点</span>
                  <div class="levelup-option-body">
                    <div class="levelup-option-title">{{ opt.title }}</div>
                    <div v-if="opt.subtitle" class="levelup-option-sub">{{ opt.subtitle }}</div>
                  </div>
                </div>
                <div class="levelup-option-right">
                  <div class="delta-group">
                    <span v-if="Math.abs(Number(opt.delta?.dpsPct) || 0) >= 0.05" class="delta-pill" :class="deltaClass(opt.delta?.dpsPct)">
                      DPS {{ fmtPct(opt.delta?.dpsPct) }}
                    </span>
                    <span v-if="Math.abs(Number(opt.delta?.ehpPct) || 0) >= 0.05" class="delta-pill" :class="deltaClass(opt.delta?.ehpPct)">
                      EHP {{ fmtPct(opt.delta?.ehpPct) }}
                    </span>
                  </div>
                  <el-button
                    v-if="canLocatePassive(opt)"
                    size="small"
                    link
                    type="primary"
                    @click="openPassiveLocator(opt)"
                  >
                    查看位置
                  </el-button>
                  <span v-if="opt.id === item.activeCard?.id" class="levelup-active-badge">
                    <el-icon><Check /></el-icon>
                    <span>当前选用</span>
                  </span>
                  <el-button
                    v-else
                    size="small"
                    plain
                    @click="onSelectLevelUpOption(opt, item.levelUpOptions)"
                  >
                    切换选用
                  </el-button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- ===================================================================
         第三层：其余详情按「防御 / 输出 / 装备」分组，默认全部折叠
         =================================================================== -->
    <div class="groups-header">
      <span class="groups-header-title">详细分析与优化分组（默认折叠，按需展开）</span>
      <el-button link size="small" @click="toggleAllGroups">
        {{ allGroupsOpen ? '收起全部分组' : '展开全部分组' }}
      </el-button>
    </div>

    <el-collapse v-model="activeGroupNames" class="accordion-stack">
      <!-- 分组 1：防御 -->
      <div ref="defenseGroupRef" class="group-panel" :class="{ open: openGroups.defense }">
        <el-collapse-item name="defense" class="group-collapse-item">
          <template #title>
            <div class="group-trigger">
              <div class="group-trigger-left">
                <span class="group-icon-box">
                  <el-icon><Lock /></el-icon>
                </span>
                <div class="group-title-col">
                  <span class="group-name">防御</span>
                  <span class="group-summary-text">承伤转换机制、四抗明细与生存体检</span>
                </div>
              </div>
              <div class="group-trigger-right">
                <div class="summary-chips">
                  <span class="summary-chip" :class="defenseCritCount > 0 ? 'danger' : 'ok'">
                    {{ defenseCritCount > 0 ? `${defenseCritCount} 项红线` : '0 红线' }}
                  </span>
                  <span v-if="defenseWarnCount > 0" class="summary-chip warn">{{ defenseWarnCount }} 项待优化</span>
                  <span v-if="activeMechanics.length > 0" class="summary-chip info">
                    {{ activeMechanics.length }} 项核心机制已生效
                  </span>
                  <span v-if="defenseOkCount > 0" class="summary-chip">{{ defenseOkCount }} 项已达标</span>
                </div>
              </div>
            </div>
          </template>

          <div class="group-body">
          <!-- 四抗与承伤转换明细矩阵 -->
          <div class="sub-block">
            <div class="sub-block-head">
              <span class="sub-block-title">抗性与承受伤害转换明细</span>
              <span class="section-sub">结合 PoB 承伤转换矩阵与抗性特殊机制实时判定</span>
            </div>
            <div class="res-matrix">
              <div
                v-for="row in resistanceMatrixRows"
                :key="row.key"
                class="res-detail-card"
                :class="row.status"
              >
                <div class="rd-top">
                  <span class="rd-name">{{ row.nameZh }}</span>
                  <span class="summary-chip" :class="row.chipClass">{{ row.badgeText }}</span>
                </div>
                <div class="rd-val">{{ row.valueDisplay }}</div>
                <div class="rd-meta">
                  <div v-for="(line, lIdx) in row.metaLines" :key="lIdx">{{ line }}</div>
                </div>
              </div>
            </div>
          </div>

          <!-- 防御与资源体检清单 -->
          <div class="sub-block">
            <div class="sub-block-head">
              <span class="sub-block-title">防御与资源体检清单</span>
              <el-button
                v-if="defenseOkCount > 0"
                link
                size="small"
                @click="showDefenseOk = !showDefenseOk"
              >
                {{ showDefenseOk ? '收起已达标项' : `展开 ${defenseOkCount} 项已达标项` }}
              </el-button>
            </div>

            <div v-if="!visibleDefenseFindings.length" class="empty-mini">
              防御与资源各项指标均已达标。
            </div>
            <div v-else class="diag-list">
              <div
                v-for="(item, idx) in visibleDefenseFindings"
                :key="`${item.title}-${idx}`"
                class="diag-row"
                :class="`sev-${item.severity}`"
              >
                <span class="diag-dot" />
                <div class="diag-content">
                  <strong>{{ item.title }}</strong>
                  <span class="detail">{{ item.detail }}</span>
                  <span v-if="item.suggestion" class="tip">建议：{{ item.suggestion }}</span>
                </div>
              </div>
            </div>
          </div>

          <!-- 防御向提升推荐（EHP 增益主导项） -->
          <div v-if="defenseUpgradeGroups.length" class="sub-block">
            <div class="sub-block-head">
              <span class="sub-block-title">防御向高收益推荐（{{ defenseUpgradeGroups.length }}）</span>
            </div>
            <div class="card-list">
              <div v-for="group in defenseUpgradeGroups" :key="group.groupKey" class="group-shell">
                <div
                  class="compact-card"
                  :class="{
                    selected: store.selectedIds.has(resolveGroupActiveCard(group).id),
                    intercepted: resolveGroupActiveCard(group).passed === false
                  }"
                >
                  <div class="compact-card-left">
                    <el-checkbox
                      v-if="resolveGroupActiveCard(group).patch"
                      :model-value="store.selectedIds.has(resolveGroupActiveCard(group).id)"
                      @change="() => store.toggleSelectCard(resolveGroupActiveCard(group))"
                    />
                    <span class="summary-chip">{{ group.isLevelUpGroup ? '升级加点' : categoryLabel(resolveGroupActiveCard(group).category) }}</span>
                    <div class="compact-card-body">
                      <div class="compact-card-title">
                        {{ resolveGroupActiveCard(group).title }}
                        <span v-if="group.isLevelUpGroup && groupOptions(group).length >= 2" class="levelup-count-pill">
                          共 {{ groupOptions(group).length }} 个加点方案
                        </span>
                        <span v-if="cardCostLabel(resolveGroupActiveCard(group))" class="price-inline">{{ cardCostLabel(resolveGroupActiveCard(group)) }}</span>
                        <span v-if="resolveGroupActiveCard(group).instantBuyout" class="instant-inline">一口价</span>
                        <el-tooltip
                          v-if="resolveRoiInfo(resolveGroupActiveCard(group))"
                          :content="resolveRoiInfo(resolveGroupActiveCard(group)).tooltip"
                          placement="top"
                          :show-after="180"
                        >
                          <span
                            class="roi-badge cursor-help"
                            :class="{ 'roi-badge--hot': resolveRoiInfo(resolveGroupActiveCard(group)).isHot }"
                          >
                            {{ resolveRoiInfo(resolveGroupActiveCard(group)).shortText }}
                          </span>
                        </el-tooltip>
                      </div>
                      <div v-if="resolveGroupActiveCard(group).subtitle" class="compact-card-sub">{{ resolveGroupActiveCard(group).subtitle }}</div>
                      <div v-if="resolveGroupActiveCard(group).warnings?.length" class="warn-line">{{ resolveGroupActiveCard(group).warnings.join('；') }}</div>
                      <div v-if="resolveGroupActiveCard(group).violations?.length" class="violation-line">
                        {{ resolveGroupActiveCard(group).violations.map(v => v.message).join('；') }}
                      </div>
                      <div v-if="resolveSwapHealth(resolveGroupActiveCard(group))?.riskLines?.length" class="swap-risk-list">
                        <div
                          v-for="(line, rIdx) in resolveSwapHealth(resolveGroupActiveCard(group)).riskLines"
                          :key="rIdx"
                          class="swap-risk-line"
                          :class="`tone-${line.tone}`"
                        >
                          {{ line.text }}
                        </div>
                      </div>
                      <el-button
                        v-if="group.isLevelUpGroup && groupOptions(group).length >= 2"
                        text
                        size="small"
                        class="levelup-toggle-btn alt-inline-toggle"
                        :aria-expanded="isExpanded('def:levelUp')"
                        @click="toggleGroup('def:levelUp')"
                      >
                        <span>{{ isExpanded('def:levelUp') ? '收起备选方案' : '展开全部加点方案' }}</span>
                        <el-icon class="levelup-chevron" :class="{ open: isExpanded('def:levelUp') }"><ArrowDown /></el-icon>
                      </el-button>
                    </div>
                  </div>
                  <div class="compact-card-right">
                    <div class="delta-group">
                      <span class="delta-pill" :class="deltaClass(resolveGroupActiveCard(group).delta?.ehpPct)">EHP {{ fmtPct(resolveGroupActiveCard(group).delta?.ehpPct) }}</span>
                      <span class="delta-pill" :class="deltaClass(resolveGroupActiveCard(group).delta?.dpsPct)">DPS {{ fmtPct(resolveGroupActiveCard(group).delta?.dpsPct) }}</span>
                      <el-tooltip
                        v-if="resolveMinionDelta(resolveGroupActiveCard(group))"
                        placement="top"
                        :show-after="160"
                      >
                        <template #content>
                          <div style="white-space: pre-line; line-height: 1.5; max-width: 320px;">{{ resolveMinionDelta(resolveGroupActiveCard(group)).tooltip }}</div>
                        </template>
                        <span
                          class="delta-pill swap-health-pill cursor-help"
                          :class="`tone-${resolveMinionDelta(resolveGroupActiveCard(group)).tone}`"
                        >
                          {{ resolveMinionDelta(resolveGroupActiveCard(group)).text }}
                        </span>
                      </el-tooltip>
                      <el-tooltip
                        v-if="resolveSwapHealth(resolveGroupActiveCard(group))"
                        :content="resolveSwapHealth(resolveGroupActiveCard(group)).tooltip"
                        placement="top"
                        :show-after="160"
                      >
                        <span
                          class="delta-pill swap-health-pill cursor-help"
                          :class="`tone-${resolveSwapHealth(resolveGroupActiveCard(group)).badgeTone}`"
                        >
                          {{ resolveSwapHealth(resolveGroupActiveCard(group)).badgeText }}
                        </span>
                      </el-tooltip>
                    </div>
                    <el-button
                      v-if="canTravelToHideout(resolveGroupActiveCard(group))"
                      size="small"
                      plain
                      type="primary"
                      :loading="isTravellingCard(resolveGroupActiveCard(group))"
                      :disabled="Boolean(travellingCardId) && !isTravellingCard(resolveGroupActiveCard(group))"
                      @click="travelToHideout(resolveGroupActiveCard(group))"
                    >
                      前往藏身处
                    </el-button>
                    <el-button
                      v-else-if="canLocatePassive(resolveGroupActiveCard(group))"
                      size="small"
                      plain
                      type="primary"
                      @click="openPassiveLocator(resolveGroupActiveCard(group))"
                    >
                      查看位置
                    </el-button>
                  </div>
                </div>

                <div v-if="group.isLevelUpGroup && groupOptions(group).length >= 2 && isExpanded('def:levelUp')" class="alt-list">
                  <div
                    v-for="(opt, optIdx) in groupOptions(group)"
                    :key="opt.id"
                    class="levelup-option-row levelup-option-row--alt"
                    :class="{ active: opt.id === resolveGroupActiveCard(group).id }"
                  >
                    <div class="levelup-option-left">
                      <span class="levelup-opt-index">{{ optIdx + 1 }}</span>
                      <span class="action-cost">需 {{ optionPointCost(opt) }} 点</span>
                      <div class="levelup-option-body">
                        <div class="levelup-option-title">{{ opt.title }}</div>
                        <div v-if="opt.subtitle" class="levelup-option-sub">{{ opt.subtitle }}</div>
                      </div>
                    </div>
                    <div class="levelup-option-right">
                      <div class="delta-group">
                        <span v-if="Math.abs(Number(opt.delta?.ehpPct) || 0) >= 0.05" class="delta-pill" :class="deltaClass(opt.delta?.ehpPct)">
                          EHP {{ fmtPct(opt.delta?.ehpPct) }}
                        </span>
                        <span v-if="Math.abs(Number(opt.delta?.dpsPct) || 0) >= 0.05" class="delta-pill" :class="deltaClass(opt.delta?.dpsPct)">
                          DPS {{ fmtPct(opt.delta?.dpsPct) }}
                        </span>
                      </div>
                      <el-button
                        v-if="canLocatePassive(opt)"
                        size="small"
                        link
                        type="primary"
                        @click="openPassiveLocator(opt)"
                      >
                        查看位置
                      </el-button>
                      <span v-if="opt.id === resolveGroupActiveCard(group).id" class="levelup-active-badge">
                        <el-icon><Check /></el-icon>
                        <span>当前选用</span>
                      </span>
                      <el-button
                        v-else
                        size="small"
                        plain
                        @click="onSelectLevelUpOption(opt, groupOptions(group))"
                      >
                        切换选用
                      </el-button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          </div>
        </el-collapse-item>
      </div>

      <!-- 分组 2：输出 -->
      <div ref="offenseGroupRef" class="group-panel" :class="{ open: openGroups.offense }">
        <el-collapse-item name="offense" class="group-collapse-item">
          <template #title>
            <div class="group-trigger">
              <div class="group-trigger-left">
                <span class="group-icon-box">
                  <el-icon><Lightning /></el-icon>
                </span>
                <div class="group-title-col">
                  <span class="group-name">输出</span>
                  <span class="group-summary-text">
                    技能宝石升级、项链涂油与天赋树优化{{ isMaxLevel ? '（Lv.100 已隐藏升级加点）' : '' }}
                  </span>
                </div>
              </div>
              <div class="group-trigger-right">
                <div class="summary-chips">
                  <span v-if="offenseCritCount > 0" class="summary-chip danger">{{ offenseCritCount }} 项红线</span>
                  <span v-if="offenseWarnCount > 0" class="summary-chip warn">{{ offenseWarnCount }} 项待优化</span>
                  <span class="summary-chip info">{{ offenseUpgradeCount }} 项可提升</span>
                  <span v-if="bestOffenseDpsPct > 0.2" class="summary-chip ok">最高 DPS +{{ bestOffenseDpsPct.toFixed(1) }}%</span>
                </div>
              </div>
            </div>
          </template>

          <div class="group-body">
          <!-- 输出体检 -->
          <div v-if="offenseFindings.length" class="sub-block">
            <div class="sub-block-head"><span class="sub-block-title">输出与主技能组体检</span></div>
            <div class="diag-list">
              <div
                v-for="(item, idx) in offenseFindings"
                :key="`${item.title}-${idx}`"
                class="diag-row"
                :class="`sev-${item.severity}`"
              >
                <span class="diag-dot" />
                <div class="diag-content">
                  <strong>{{ item.title }}</strong>
                  <span class="detail">{{ item.detail }}</span>
                  <span v-if="item.suggestion" class="tip">建议：{{ item.suggestion }}</span>
                </div>
              </div>
            </div>
          </div>

          <!-- 项链涂油 -->
          <div class="sub-block">
            <div class="sub-block-head">
              <span class="sub-block-title">项链涂油全量试算</span>
              <span class="section-sub">当前涂油：{{ currentAnoint || '无' }}</span>
            </div>
            <div v-if="!anointGroup" class="empty-mini">当前涂油已较优或未装备项链。</div>
            <div v-else class="group-shell">
              <div
                class="compact-card"
                :class="{ selected: store.selectedIds.has(anointGroup.primary.id), intercepted: !anointGroup.primary.passed }"
              >
                <div class="compact-card-left">
                  <el-checkbox
                    :model-value="store.selectedIds.has(anointGroup.primary.id)"
                    @change="() => store.toggleSelectCard(anointGroup.primary)"
                  />
                  <span class="summary-chip ok">最优涂油</span>
                  <div class="compact-card-body">
                    <div class="compact-card-title">
                      {{ anointGroup.primary.title }}
                      <span v-if="cardCostLabel(anointGroup.primary)" class="price-inline">{{ cardCostLabel(anointGroup.primary) }}</span>
                      <el-tooltip
                        v-if="resolveRoiInfo(anointGroup.primary)"
                        :content="resolveRoiInfo(anointGroup.primary).tooltip"
                        placement="top"
                        :show-after="180"
                      >
                        <span
                          class="roi-badge cursor-help"
                          :class="{ 'roi-badge--hot': resolveRoiInfo(anointGroup.primary).isHot }"
                        >
                          {{ resolveRoiInfo(anointGroup.primary).shortText }}
                        </span>
                      </el-tooltip>
                    </div>
                    <div class="compact-card-sub">{{ anointGroup.primary.subtitle }}</div>
                    <div v-if="anointGroup.primary.stats?.length" class="item-mods">
                      <span v-for="(s, idx) in anointGroup.primary.stats" :key="idx" class="mod-chip">{{ s }}</span>
                    </div>
                    <div v-if="anointGroup.primary.warnings?.length" class="warn-line">{{ anointGroup.primary.warnings.join('；') }}</div>
                    <div v-if="anointGroup.primary.violations?.length" class="violation-line">约束提示：{{ anointGroup.primary.violations.map(v => v.message).join('；') }}</div>
                    <div v-if="resolveSwapHealth(anointGroup.primary)?.riskLines?.length" class="swap-risk-list">
                      <div
                        v-for="(line, rIdx) in resolveSwapHealth(anointGroup.primary).riskLines"
                        :key="rIdx"
                        class="swap-risk-line"
                        :class="`tone-${line.tone}`"
                      >
                        {{ line.text }}
                      </div>
                    </div>
                    <el-button
                      v-if="anointGroup.alternatives.length"
                      link
                      size="small"
                      type="primary"
                      class="alt-btn"
                      @click="toggleGroup('tree:anoint')"
                    >
                      {{ isExpanded('tree:anoint') ? `收起其余 ${anointGroup.alternatives.length} 个次级涂油` : `展开其余 ${anointGroup.alternatives.length} 个次级涂油` }}
                    </el-button>
                  </div>
                </div>
                <div class="compact-card-right">
                  <div class="delta-group">
                    <span class="delta-pill" :class="deltaClass(anointGroup.primary.delta?.dpsPct)">DPS {{ fmtPct(anointGroup.primary.delta?.dpsPct) }}</span>
                    <span class="delta-pill" :class="deltaClass(anointGroup.primary.delta?.ehpPct)">EHP {{ fmtPct(anointGroup.primary.delta?.ehpPct) }}</span>
                    <el-tooltip
                      v-if="resolveMinionDelta(anointGroup.primary)"
                      placement="top"
                      :show-after="160"
                    >
                      <template #content>
                        <div style="white-space: pre-line; line-height: 1.5; max-width: 320px;">{{ resolveMinionDelta(anointGroup.primary).tooltip }}</div>
                      </template>
                      <span
                        class="delta-pill swap-health-pill cursor-help"
                        :class="`tone-${resolveMinionDelta(anointGroup.primary).tone}`"
                      >
                        {{ resolveMinionDelta(anointGroup.primary).text }}
                      </span>
                    </el-tooltip>
                    <el-tooltip
                      v-if="resolveSwapHealth(anointGroup.primary)"
                      :content="resolveSwapHealth(anointGroup.primary).tooltip"
                      placement="top"
                      :show-after="160"
                    >
                      <span
                        class="delta-pill swap-health-pill cursor-help"
                        :class="`tone-${resolveSwapHealth(anointGroup.primary).badgeTone}`"
                      >
                        {{ resolveSwapHealth(anointGroup.primary).badgeText }}
                      </span>
                    </el-tooltip>
                  </div>
                </div>
              </div>

              <div v-if="anointGroup.alternatives.length && isExpanded('tree:anoint')" class="alt-list">
                <div
                  v-for="alt in anointGroup.alternatives"
                  :key="alt.id"
                  class="compact-card alt-card"
                  :class="{ selected: store.selectedIds.has(alt.id), intercepted: !alt.passed }"
                >
                  <div class="compact-card-left">
                    <el-checkbox
                      :model-value="store.selectedIds.has(alt.id)"
                      @change="() => store.toggleSelectCard(alt)"
                    />
                    <span class="summary-chip">备选</span>
                    <div class="compact-card-body">
                      <div class="compact-card-title">
                        {{ alt.title }}
                        <span v-if="cardCostLabel(alt)" class="price-inline">{{ cardCostLabel(alt) }}</span>
                        <el-tooltip
                          v-if="resolveRoiInfo(alt)"
                          :content="resolveRoiInfo(alt).tooltip"
                          placement="top"
                          :show-after="180"
                        >
                          <span
                            class="roi-badge cursor-help"
                            :class="{ 'roi-badge--hot': resolveRoiInfo(alt).isHot }"
                          >
                            {{ resolveRoiInfo(alt).shortText }}
                          </span>
                        </el-tooltip>
                      </div>
                      <div class="compact-card-sub">{{ alt.subtitle }}</div>
                    </div>
                  </div>
                  <div class="compact-card-right">
                    <div class="delta-group">
                      <span class="delta-pill" :class="deltaClass(alt.delta?.dpsPct)">DPS {{ fmtPct(alt.delta?.dpsPct) }}</span>
                      <span class="delta-pill" :class="deltaClass(alt.delta?.ehpPct)">EHP {{ fmtPct(alt.delta?.ehpPct) }}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- 宝石与辅助 -->
          <div class="sub-block">
            <div class="sub-block-head">
              <span class="sub-block-title">宝石与辅助优化（{{ gemGroups.length }}）</span>
              <span class="section-sub">同孔位次级方案自动合并收起</span>
            </div>
            <div v-if="!gemGroups.length" class="empty-mini">当前各启用技能组宝石已接近最优。</div>
            <div v-else class="card-list">
              <div v-for="group in gemGroups" :key="group.groupKey" class="group-shell">
                <div
                  class="compact-card"
                  :class="{ selected: store.selectedIds.has(group.primary.id), intercepted: !group.primary.passed }"
                >
                  <div class="compact-card-left">
                    <el-checkbox
                      :model-value="store.selectedIds.has(group.primary.id)"
                      @change="() => store.toggleSelectCard(group.primary)"
                    />
                    <span class="summary-chip" :class="group.primary.subType === 'replaceSupport' ? 'warn' : 'ok'">
                      {{ gemTagLabel(group.primary.subType) }}
                    </span>
                    <div class="compact-card-body">
                      <div class="compact-card-title">
                        {{ group.primary.title }}
                        <span v-if="cardCostLabel(group.primary)" class="price-inline">{{ cardCostLabel(group.primary) }}</span>
                        <el-tooltip
                          v-if="resolveRoiInfo(group.primary)"
                          :content="resolveRoiInfo(group.primary).tooltip"
                          placement="top"
                          :show-after="180"
                        >
                          <span
                            class="roi-badge cursor-help"
                            :class="{ 'roi-badge--hot': resolveRoiInfo(group.primary).isHot }"
                          >
                            {{ resolveRoiInfo(group.primary).shortText }}
                          </span>
                        </el-tooltip>
                      </div>
                      <div class="compact-card-sub">{{ group.primary.subtitle }}</div>
                      <div v-if="group.primary.warnings?.length" class="warn-line">{{ group.primary.warnings.join('；') }}</div>
                      <div v-if="group.primary.violations?.length" class="violation-line">约束提示：{{ group.primary.violations.map(v => v.message).join('；') }}</div>
                      <div v-if="resolveSwapHealth(group.primary)?.riskLines?.length" class="swap-risk-list">
                        <div
                          v-for="(line, rIdx) in resolveSwapHealth(group.primary).riskLines"
                          :key="rIdx"
                          class="swap-risk-line"
                          :class="`tone-${line.tone}`"
                        >
                          {{ line.text }}
                        </div>
                      </div>
                      <el-button
                        v-if="group.alternatives.length"
                        link
                        size="small"
                        type="primary"
                        class="alt-btn"
                        @click="toggleGroup(`gem:${group.groupKey}`)"
                      >
                        {{ isExpanded(`gem:${group.groupKey}`) ? `收起同孔位其余 ${group.alternatives.length} 个方案` : `展开同孔位其余 ${group.alternatives.length} 个方案` }}
                      </el-button>
                    </div>
                  </div>
                  <div class="compact-card-right">
                    <div class="delta-group">
                      <span class="delta-pill" :class="deltaClass(group.primary.delta?.dpsPct)">DPS {{ fmtPct(group.primary.delta?.dpsPct) }}</span>
                      <span class="delta-pill" :class="deltaClass(group.primary.delta?.ehpPct)">EHP {{ fmtPct(group.primary.delta?.ehpPct) }}</span>
                      <el-tooltip
                        v-if="resolveMinionDelta(group.primary)"
                        placement="top"
                        :show-after="160"
                      >
                        <template #content>
                          <div style="white-space: pre-line; line-height: 1.5; max-width: 320px;">{{ resolveMinionDelta(group.primary).tooltip }}</div>
                        </template>
                        <span
                          class="delta-pill swap-health-pill cursor-help"
                          :class="`tone-${resolveMinionDelta(group.primary).tone}`"
                        >
                          {{ resolveMinionDelta(group.primary).text }}
                        </span>
                      </el-tooltip>
                      <el-tooltip
                        v-if="resolveSwapHealth(group.primary)"
                        :content="resolveSwapHealth(group.primary).tooltip"
                        placement="top"
                        :show-after="160"
                      >
                        <span
                          class="delta-pill swap-health-pill cursor-help"
                          :class="`tone-${resolveSwapHealth(group.primary).badgeTone}`"
                        >
                          {{ resolveSwapHealth(group.primary).badgeText }}
                        </span>
                      </el-tooltip>
                    </div>
                  </div>
                </div>

                <div v-if="group.alternatives.length && isExpanded(`gem:${group.groupKey}`)" class="alt-list">
                  <div
                    v-for="alt in group.alternatives"
                    :key="alt.id"
                    class="compact-card alt-card"
                    :class="{ selected: store.selectedIds.has(alt.id), intercepted: !alt.passed }"
                  >
                    <div class="compact-card-left">
                      <el-checkbox
                        :model-value="store.selectedIds.has(alt.id)"
                        @change="() => store.toggleSelectCard(alt)"
                      />
                      <span class="summary-chip">备选</span>
                      <div class="compact-card-body">
                        <div class="compact-card-title">{{ alt.title }}</div>
                        <div class="compact-card-sub">{{ alt.subtitle }}</div>
                      </div>
                    </div>
                    <div class="compact-card-right">
                      <div class="delta-group">
                        <span class="delta-pill" :class="deltaClass(alt.delta?.dpsPct)">DPS {{ fmtPct(alt.delta?.dpsPct) }}</span>
                        <span class="delta-pill" :class="deltaClass(alt.delta?.ehpPct)">EHP {{ fmtPct(alt.delta?.ehpPct) }}</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- 天赋树深度优化 -->
          <div class="sub-block">
            <div class="sub-block-head">
              <span class="sub-block-title">
                天赋树深度优化（{{ passiveGroups.length }}）
              </span>
              <span class="section-sub">
                {{ isMaxLevel ? 'Lv.100 满级角色已隐藏升级加点，仅展示 0 点专精切换与等价改点' : '专精切换 / 升级加点（合并展示） / 分支重组，按目标合并' }}
              </span>
            </div>
            <div v-if="!passiveGroups.length" class="empty-mini">
              {{ isMaxLevel
                ? '当前 100 级满级角色暂未发现明显高收益的专精切换或退点重组方案。'
                : '暂未发现明显高收益的专精切换、多步大点或可替换分支。' }}
            </div>
            <div v-else class="card-list">
              <div v-for="group in passiveGroups" :key="group.groupKey" class="group-shell">
                <div
                  class="compact-card"
                  :class="{
                    selected: store.selectedIds.has(resolveGroupActiveCard(group).id),
                    intercepted: !resolveGroupActiveCard(group).passed,
                    'tradeoff-card': isSoftTradeoff(resolveGroupActiveCard(group))
                  }"
                >
                  <div class="compact-card-left">
                    <el-checkbox
                      :model-value="store.selectedIds.has(resolveGroupActiveCard(group).id)"
                      @change="() => store.toggleSelectCard(resolveGroupActiveCard(group))"
                    />
                    <span class="summary-chip" :class="resolveGroupActiveCard(group).subType === 'mastery' ? 'warn' : 'info'">
                      {{ passiveSubTypeLabel(resolveGroupActiveCard(group)) }}
                    </span>
                    <div class="compact-card-body">
                      <div class="compact-card-title">
                        {{ resolveGroupActiveCard(group).title }}
                        <span v-if="group.isLevelUpGroup && groupOptions(group).length >= 2" class="levelup-count-pill">
                          共 {{ groupOptions(group).length }} 个加点方案
                        </span>
                        <span v-if="cardCostLabel(resolveGroupActiveCard(group))" class="price-inline">{{ cardCostLabel(resolveGroupActiveCard(group)) }}</span>
                        <el-tooltip
                          v-if="resolveRoiInfo(resolveGroupActiveCard(group))"
                          :content="resolveRoiInfo(resolveGroupActiveCard(group)).tooltip"
                          placement="top"
                          :show-after="180"
                        >
                          <span
                            class="roi-badge cursor-help"
                            :class="{ 'roi-badge--hot': resolveRoiInfo(resolveGroupActiveCard(group)).isHot }"
                          >
                            {{ resolveRoiInfo(resolveGroupActiveCard(group)).shortText }}
                          </span>
                        </el-tooltip>
                      </div>
                      <div class="compact-card-sub">{{ resolveGroupActiveCard(group).subtitle }}</div>
                      <div v-if="resolveGroupActiveCard(group).warnings?.length" :class="isSoftTradeoff(resolveGroupActiveCard(group)) ? 'warn-tradeoff' : 'warn-line'">
                        {{ resolveGroupActiveCard(group).warnings.join('；') }}
                      </div>
                      <div v-if="resolveGroupActiveCard(group).violations?.length" class="violation-line">
                        约束提示：{{ resolveGroupActiveCard(group).violations.map(v => v.message).join('；') }}
                      </div>
                      <div v-if="resolveSwapHealth(resolveGroupActiveCard(group))?.riskLines?.length" class="swap-risk-list">
                        <div
                          v-for="(line, rIdx) in resolveSwapHealth(resolveGroupActiveCard(group)).riskLines"
                          :key="rIdx"
                          class="swap-risk-line"
                          :class="`tone-${line.tone}`"
                        >
                          {{ line.text }}
                        </div>
                      </div>
                      <el-button
                        v-if="group.isLevelUpGroup && groupOptions(group).length >= 2"
                        text
                        size="small"
                        class="levelup-toggle-btn alt-inline-toggle"
                        :aria-expanded="isExpanded(`pas:${group.groupKey}`)"
                        @click="toggleGroup(`pas:${group.groupKey}`)"
                      >
                        <span>{{ isExpanded(`pas:${group.groupKey}`) ? '收起备选方案' : '展开全部加点方案' }}</span>
                        <el-icon class="levelup-chevron" :class="{ open: isExpanded(`pas:${group.groupKey}`) }"><ArrowDown /></el-icon>
                      </el-button>
                      <el-button
                        v-else-if="group.alternatives.length"
                        link
                        size="small"
                        type="primary"
                        class="alt-btn"
                        @click="toggleGroup(`pas:${group.groupKey}`)"
                      >
                        {{ isExpanded(`pas:${group.groupKey}`) ? `收起同目标其余 ${group.alternatives.length} 种方案` : `展开同目标其余 ${group.alternatives.length} 种方案` }}
                      </el-button>
                    </div>
                  </div>
                  <div class="compact-card-right">
                    <div class="delta-group">
                      <span class="delta-pill" :class="deltaClass(resolveGroupActiveCard(group).delta?.dpsPct)">DPS {{ fmtPct(resolveGroupActiveCard(group).delta?.dpsPct) }}</span>
                      <span class="delta-pill" :class="deltaClass(resolveGroupActiveCard(group).delta?.ehpPct)">EHP {{ fmtPct(resolveGroupActiveCard(group).delta?.ehpPct) }}</span>
                      <el-tooltip
                        v-if="resolveMinionDelta(resolveGroupActiveCard(group))"
                        placement="top"
                        :show-after="160"
                      >
                        <template #content>
                          <div style="white-space: pre-line; line-height: 1.5; max-width: 320px;">{{ resolveMinionDelta(resolveGroupActiveCard(group)).tooltip }}</div>
                        </template>
                        <span
                          class="delta-pill swap-health-pill cursor-help"
                          :class="`tone-${resolveMinionDelta(resolveGroupActiveCard(group)).tone}`"
                        >
                          {{ resolveMinionDelta(resolveGroupActiveCard(group)).text }}
                        </span>
                      </el-tooltip>
                      <el-tooltip
                        v-if="resolveSwapHealth(resolveGroupActiveCard(group))"
                        :content="resolveSwapHealth(resolveGroupActiveCard(group)).tooltip"
                        placement="top"
                        :show-after="160"
                      >
                        <span
                          class="delta-pill swap-health-pill cursor-help"
                          :class="`tone-${resolveSwapHealth(resolveGroupActiveCard(group)).badgeTone}`"
                        >
                          {{ resolveSwapHealth(resolveGroupActiveCard(group)).badgeText }}
                        </span>
                      </el-tooltip>
                    </div>
                    <el-button
                      v-if="canLocatePassive(resolveGroupActiveCard(group))"
                      size="small"
                      type="primary"
                      plain
                      @click="openPassiveLocator(resolveGroupActiveCard(group))"
                    >
                      查看位置
                    </el-button>
                  </div>
                </div>

                <div v-if="group.isLevelUpGroup && groupOptions(group).length >= 2 && isExpanded(`pas:${group.groupKey}`)" class="alt-list">
                  <div
                    v-for="(opt, optIdx) in groupOptions(group)"
                    :key="opt.id"
                    class="levelup-option-row levelup-option-row--alt"
                    :class="{ active: opt.id === resolveGroupActiveCard(group).id }"
                  >
                    <div class="levelup-option-left">
                      <span class="levelup-opt-index">{{ optIdx + 1 }}</span>
                      <span class="action-cost">需 {{ optionPointCost(opt) }} 点</span>
                      <div class="levelup-option-body">
                        <div class="levelup-option-title">{{ opt.title }}</div>
                        <div v-if="opt.subtitle" class="levelup-option-sub">{{ opt.subtitle }}</div>
                      </div>
                    </div>
                    <div class="levelup-option-right">
                      <div class="delta-group">
                        <span v-if="Math.abs(Number(opt.delta?.dpsPct) || 0) >= 0.05" class="delta-pill" :class="deltaClass(opt.delta?.dpsPct)">
                          DPS {{ fmtPct(opt.delta?.dpsPct) }}
                        </span>
                        <span v-if="Math.abs(Number(opt.delta?.ehpPct) || 0) >= 0.05" class="delta-pill" :class="deltaClass(opt.delta?.ehpPct)">
                          EHP {{ fmtPct(opt.delta?.ehpPct) }}
                        </span>
                      </div>
                      <el-button
                        v-if="canLocatePassive(opt)"
                        size="small"
                        link
                        type="primary"
                        @click="openPassiveLocator(opt)"
                      >
                        查看位置
                      </el-button>
                      <span v-if="opt.id === resolveGroupActiveCard(group).id" class="levelup-active-badge">
                        <el-icon><Check /></el-icon>
                        <span>当前选用</span>
                      </span>
                      <el-button
                        v-else
                        size="small"
                        plain
                        @click="onSelectLevelUpOption(opt, groupOptions(group))"
                      >
                        切换选用
                      </el-button>
                    </div>
                  </div>
                </div>

                <div v-else-if="!group.isLevelUpGroup && group.alternatives.length && isExpanded(`pas:${group.groupKey}`)" class="alt-list">
                  <div
                    v-for="alt in group.alternatives"
                    :key="alt.id"
                    class="compact-card alt-card"
                    :class="{ selected: store.selectedIds.has(alt.id), intercepted: !alt.passed }"
                  >
                    <div class="compact-card-left">
                      <el-checkbox
                        :model-value="store.selectedIds.has(alt.id)"
                        @change="() => store.toggleSelectCard(alt)"
                      />
                      <span class="summary-chip">{{ passiveSubTypeLabel(alt) }}</span>
                      <div class="compact-card-body">
                        <div class="compact-card-title">{{ alt.title }}</div>
                        <div class="compact-card-sub">{{ alt.subtitle }}</div>
                      </div>
                    </div>
                    <div class="compact-card-right">
                      <div class="delta-group">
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
          </div>
          </div>
        </el-collapse-item>
      </div>

      <!-- 分组 3：装备（装备/药剂/属性体检 + 市集换装试算 + 参考 PoB 抄作业） -->
      <div ref="equipmentGroupRef" class="group-panel" :class="{ open: openGroups.equipment }">
        <el-collapse-item name="equipment" class="group-collapse-item">
          <template #title>
            <div class="group-trigger">
              <div class="group-trigger-left">
                <span class="group-icon-box">
                  <el-icon><Box /></el-icon>
                </span>
                <div class="group-title-col">
                  <span class="group-name">装备</span>
                  <span class="group-summary-text">装备/药剂体检、槽位脱装缺口、市集换装试算与参考对比</span>
                </div>
              </div>
              <div class="group-trigger-right">
                <div class="summary-chips">
                  <span v-if="equipmentCritCount > 0" class="summary-chip danger">{{ equipmentCritCount }} 项红线</span>
                  <span v-else class="summary-chip ok">属性全部达标</span>
                  <span v-if="equipmentWarnCount > 0" class="summary-chip warn">{{ equipmentWarnCount }} 项待完善</span>
                  <span class="summary-chip">
                    {{ scannedSlotCount > 0 ? `已扫描 ${scannedSlotCount} 槽位` : `${slotWeights.length + jewelSlotWeights.length} 个槽位可寻装` }}
                  </span>
                </div>
              </div>
            </div>
          </template>

          <div class="group-body">
          <!-- 装备、药剂与属性体检 -->
          <div class="sub-block">
            <div class="sub-block-head"><span class="sub-block-title">装备、药剂与属性体检</span></div>
            <div class="diag-list">
              <div
                v-for="(item, idx) in equipmentFindings"
                :key="`${item.title}-${idx}`"
                class="diag-row"
                :class="`sev-${item.severity}`"
              >
                <span class="diag-dot" />
                <div class="diag-content">
                  <strong>{{ item.title }}</strong>
                  <span class="detail">{{ item.detail }}</span>
                  <span v-if="item.suggestion" class="tip">建议：{{ item.suggestion }}</span>
                </div>
              </div>
              <div v-if="!hasAttributeDeficit" class="diag-row sev-ok">
                <span class="diag-dot" />
                <div class="diag-content">
                  <strong>
                    角色属性全部达标（力 {{ Math.round(metrics.str || 0) }}/{{ Math.round(metrics.reqStr || 0) }} · 敏 {{ Math.round(metrics.dex || 0) }}/{{ Math.round(metrics.reqDex || 0) }} · 智 {{ Math.round(metrics.int || 0) }}/{{ Math.round(metrics.reqInt || 0) }}）
                  </strong>
                  <span class="detail">满足全部装备与技能石需求，属性达标即通过。</span>
                </div>
              </div>
            </div>
          </div>

          <!-- 守望之眼（三相珠宝）本地秒算与按需在售查价 -->
          <div v-if="watchersEye" class="sub-block watchers-eye-block">
            <div class="sub-block-head">
              <div class="we-head-left">
                <span class="sub-block-title">守望之眼（三相珠宝）寻优</span>
                <el-tooltip :content="watchersEye.targetHint" placement="top">
                  <el-tag
                    size="small"
                    :type="watchersEye.targetMode === 'virtual_socket' ? 'warning' : (watchersEye.targetMode === 'replace_existing_we' ? 'info' : 'success')"
                    effect="plain"
                    class="cursor-help"
                  >
                    {{ watchersEye.targetModeLabel }}
                  </el-tag>
                </el-tooltip>
                <span v-if="watchersEye.elapsedMs > 0" class="section-sub">
                  本地秒算 {{ watchersEye.elapsedMs }}ms
                </span>
              </div>
              <div class="we-head-right">
                <el-radio-group
                  v-if="watchersEye.singleMods?.length || watchersEye.doubleMods?.length"
                  :model-value="activeWatchersEyeMode"
                  size="small"
                  @update:model-value="val => { watchersEyeTab = val }"
                >
                  <el-radio-button value="double" :disabled="!watchersEye.doubleMods?.length">
                    双词缀组合 ({{ watchersEye.doubleMods?.length || 0 }})
                  </el-radio-button>
                  <el-radio-button value="single">
                    单条词缀 ({{ watchersEye.singleMods?.length || 0 }})
                  </el-radio-button>
                </el-radio-group>
              </div>
            </div>

            <div class="we-aura-bar">
              <span class="we-aura-caption">常驻生效光环：</span>
              <template v-if="watchersEye.activeAuras?.length">
                <el-tag
                  v-for="aura in watchersEye.activeAuras"
                  :key="aura.nameEn"
                  size="small"
                  effect="plain"
                >
                  {{ aura.nameZh }}
                </el-tag>
              </template>
              <span v-else class="section-sub">当前未检测到已开启的三相常驻光环</span>
              <el-tooltip
                v-if="watchersEye.excludedVaalOnlyAuras?.length"
                :content="`以下光环当前处于「仅用瓦尔（常驻关闭）」状态，已自动排除：${watchersEye.excludedVaalOnlyAuras.map(a => a.nameZh).join('、')}`"
                placement="top"
              >
                <el-tag size="small" type="info" effect="plain" class="cursor-help">
                  已排除 {{ watchersEye.excludedVaalOnlyAuras.length }} 个仅瓦尔光环
                </el-tag>
              </el-tooltip>
              <el-tooltip
                v-if="watchersEye.currentWatchersEye?.modsZh?.length"
                :content="formatWatchersEyeBaselineTooltip(watchersEye.currentWatchersEye)"
                placement="top"
              >
                <el-tag size="small" type="info" effect="plain" class="cursor-help">
                  已装备三相基准
                </el-tag>
              </el-tooltip>
            </div>

            <el-alert v-if="store.watchersEyeError" :title="store.watchersEyeError" type="error" :closable="false" show-icon />

            <div v-if="!watchersEye.activeAuras?.length" class="empty-mini">
              未检测到常驻生效的三相光环（如坚定、优雅、精准、骄傲、憎恨等）；若为瓦尔光环，请在上方「光环与战斗配置」确认常驻部分已开启。
            </div>
            <div v-else-if="!visibleWatchersEyeCombos.length" class="empty-mini">
              当前常驻光环下暂无符合条件的守望之眼词缀组合。
            </div>
            <div v-else class="card-list">
              <div
                v-for="(combo, cIdx) in visibleWatchersEyeCombos"
                :key="combo.comboId"
                class="group-shell"
              >
                <div
                  class="compact-card"
                  :class="{
                    selected: combo.patch && store.selectedIds.has(combo.comboId),
                    intercepted: combo.passed === false
                  }"
                >
                  <div class="compact-card-left">
                    <el-checkbox
                      v-if="combo.patch"
                      :model-value="store.selectedIds.has(combo.comboId)"
                      @change="() => store.toggleSelectCard(toWatchersEyeBundleCard(combo))"
                    />
                    <span class="we-rank-index">{{ cIdx + 1 }}</span>
                    <div class="compact-card-body">
                      <div class="we-mod-lines">
                        <span
                          v-for="aura in combo.auras"
                          :key="aura.nameEn"
                          class="summary-chip info"
                        >
                          {{ aura.nameZh }}
                        </span>
                        <span class="we-mod-text">{{ (combo.modLinesZh || [combo.textZh]).join(' ＋ ') }}</span>
                      </div>
                      <div v-if="combo.violations?.length" class="violation-line">
                        约束提示：{{ combo.violations.map(v => v.message).join('；') }}
                      </div>
                    </div>
                  </div>
                  <div class="compact-card-right">
                    <div class="delta-group">
                      <span
                        v-if="Math.abs(Number(combo.delta?.dpsPct) || 0) >= 0.05"
                        class="delta-pill"
                        :class="deltaClass(combo.delta?.dpsPct)"
                      >
                        DPS {{ fmtPct(combo.delta?.dpsPct) }}
                      </span>
                      <span
                        v-if="combo.delta?.ehpAsymptotic && Math.abs(Number(combo.delta?.physMaxHitPct) || 0) >= 0.05"
                        class="delta-pill"
                        :class="deltaClass(combo.delta?.physMaxHitPct)"
                      >
                        物理一击 {{ fmtPct(combo.delta?.physMaxHitPct) }}
                      </span>
                      <span
                        v-if="combo.delta?.ehpAsymptotic && Math.abs(Number(combo.delta?.eleMaxHitPct) || 0) >= 0.05"
                        class="delta-pill"
                        :class="deltaClass(combo.delta?.eleMaxHitPct)"
                      >
                        元素一击 {{ fmtPct(combo.delta?.eleMaxHitPct) }}
                      </span>
                      <el-tooltip
                        v-if="combo.delta?.ehpAsymptotic && Math.abs(resolveDisplayEhpPct(combo.delta)) >= 0.05"
                        :content="formatAsymptoticEhpTooltip(combo.delta)"
                        placement="top"
                        :show-after="160"
                      >
                        <span
                          class="delta-pill cursor-help"
                          :class="deltaClass(resolveDisplayEhpPct(combo.delta))"
                        >
                          EHP {{ fmtPct(resolveDisplayEhpPct(combo.delta)) }}
                        </span>
                      </el-tooltip>
                      <span
                        v-else-if="!combo.delta?.ehpAsymptotic && Math.abs(Number(combo.delta?.ehpPct) || 0) >= 0.05"
                        class="delta-pill"
                        :class="deltaClass(combo.delta?.ehpPct)"
                      >
                        EHP {{ fmtPct(combo.delta?.ehpPct) }}
                      </span>
                      <span
                        v-if="!hasSignificantWatchersEyeDelta(combo.delta)"
                        class="delta-pill neu"
                      >
                        功能/机制词缀
                      </span>
                    </div>
                    <div class="we-row-actions">
                      <el-button
                        size="small"
                        plain
                        :disabled="!combo.tradeQueryable"
                        @click="store.openWatchersEyeTrade(combo)"
                      >
                        打开市集
                      </el-button>
                      <el-button
                        size="small"
                        type="primary"
                        plain
                        :loading="store.watchersEyeScanningComboId === combo.comboId"
                        :disabled="!combo.tradeQueryable || Boolean(store.hasActiveTask && store.watchersEyeScanningComboId !== combo.comboId)"
                        @click="store.scanWatchersEyeCombo(combo)"
                      >
                        {{ watchersEyeResults[combo.comboId] ? '重新试算在售' : '试算在售' }}
                      </el-button>
                    </div>
                  </div>
                </div>

                <!-- 按需拉取的在售三相挂单实算结果（真实 Roll + 附带第 3 条词缀 + 每 D 性价比） -->
                <div v-if="watchersEyeResults[combo.comboId]" class="trade-result-box we-live-result">
                  <div class="trade-result-meta">
                    <span>
                      <template v-if="watchersEyeResults[combo.comboId].budgetDivine != null">
                        预算 ≤{{ watchersEyeResults[combo.comboId].budgetDivine }}D ·
                      </template>
                      在售匹配 {{ watchersEyeResults[combo.comboId].totalMatched }} 颗 · 通过 {{ watchersEyeResults[combo.comboId].recommended.length }} 颗
                      <template v-if="watchersEyeResults[combo.comboId].intercepted?.length">
                        · 拦截 {{ watchersEyeResults[combo.comboId].intercepted.length }} 颗
                      </template>
                    </span>
                    <el-button
                      v-if="watchersEyeResults[combo.comboId].officialSearchUrl"
                      link
                      size="small"
                      type="primary"
                      @click="openTrade(watchersEyeResults[combo.comboId].officialSearchUrl)"
                    >
                      打开官方市集筛选页
                    </el-button>
                  </div>

                  <div v-if="!watchersEyeResults[combo.comboId].recommended.length" class="empty-mini">
                    当前预算内暂未拉取到满足硬约束的在售守望之眼；可适当提高单件预算上限或直接打开官方市集浏览。
                  </div>
                  <template v-else>
                    <div
                      v-for="(card, idx) in visibleWatchersEyeLiveCards(combo.comboId)"
                      :key="card.id"
                      class="compact-card alt-card"
                      :class="{ selected: card.patch && store.selectedIds.has(card.id) }"
                    >
                      <div class="compact-card-left">
                        <el-checkbox
                          v-if="card.patch"
                          :model-value="store.selectedIds.has(card.id)"
                          @change="() => store.toggleSelectCard(card)"
                        />
                        <span class="summary-chip" :class="idx === 0 ? 'ok' : ''">{{ idx === 0 ? '优选' : '备选' }}</span>
                        <div class="compact-card-body">
                          <div class="compact-card-title">
                            {{ card.title }}
                            <span class="price-inline">{{ cardCostLabel(card) || card.priceText }}</span>
                            <span v-if="card.instantBuyout" class="instant-inline">一口价</span>
                            <el-tooltip
                              v-if="resolveRoiInfo(card, watchersEyeResults[combo.comboId]?.dcRate)"
                              :content="resolveRoiInfo(card, watchersEyeResults[combo.comboId]?.dcRate).tooltip"
                              placement="top"
                              :show-after="180"
                            >
                              <span
                                class="roi-badge cursor-help"
                                :class="{ 'roi-badge--hot': resolveRoiInfo(card, watchersEyeResults[combo.comboId]?.dcRate).isHot }"
                              >
                                {{ resolveRoiInfo(card, watchersEyeResults[combo.comboId]?.dcRate).shortText }}
                              </span>
                            </el-tooltip>
                          </div>
                          <div class="item-mods">
                            <span
                              v-for="(m, mIdx) in (card.mods || []).slice(0, 6)"
                              :key="mIdx"
                              class="mod-chip"
                              :class="modChipClass(m)"
                            >{{ m }}</span>
                          </div>
                          <div v-if="card.warnings?.length" class="warn-line">{{ card.warnings.join('；') }}</div>
                          <div v-if="resolveSwapHealth(card)?.riskLines?.length" class="swap-risk-list">
                            <div
                              v-for="(line, rIdx) in resolveSwapHealth(card).riskLines"
                              :key="rIdx"
                              class="swap-risk-line"
                              :class="`tone-${line.tone}`"
                            >
                              {{ line.text }}
                            </div>
                          </div>
                        </div>
                      </div>
                      <div class="compact-card-right">
                        <div class="delta-group">
                          <span class="delta-pill" :class="deltaClass(card.delta?.dpsPct)">DPS {{ fmtPct(card.delta?.dpsPct) }}</span>
                          <span
                            v-if="card.delta?.ehpAsymptotic && Math.abs(Number(card.delta?.physMaxHitPct) || 0) >= 0.05"
                            class="delta-pill"
                            :class="deltaClass(card.delta?.physMaxHitPct)"
                          >
                            物理一击 {{ fmtPct(card.delta?.physMaxHitPct) }}
                          </span>
                          <span
                            v-if="card.delta?.ehpAsymptotic && Math.abs(Number(card.delta?.eleMaxHitPct) || 0) >= 0.05"
                            class="delta-pill"
                            :class="deltaClass(card.delta?.eleMaxHitPct)"
                          >
                            元素一击 {{ fmtPct(card.delta?.eleMaxHitPct) }}
                          </span>
                          <el-tooltip
                            v-if="card.delta?.ehpAsymptotic"
                            :content="formatAsymptoticEhpTooltip(card.delta)"
                            placement="top"
                            :show-after="160"
                          >
                            <span
                              class="delta-pill cursor-help"
                              :class="deltaClass(resolveDisplayEhpPct(card.delta))"
                            >
                              EHP {{ fmtPct(resolveDisplayEhpPct(card.delta)) }}
                            </span>
                          </el-tooltip>
                          <span v-else class="delta-pill" :class="deltaClass(card.delta?.ehpPct)">EHP {{ fmtPct(card.delta?.ehpPct) }}</span>
                          <el-tooltip
                            v-if="resolveMinionDelta(card)"
                            placement="top"
                            :show-after="160"
                          >
                            <template #content>
                              <div style="white-space: pre-line; line-height: 1.5; max-width: 320px;">{{ resolveMinionDelta(card).tooltip }}</div>
                            </template>
                            <span
                              class="delta-pill swap-health-pill cursor-help"
                              :class="`tone-${resolveMinionDelta(card).tone}`"
                            >
                              {{ resolveMinionDelta(card).text }}
                            </span>
                          </el-tooltip>
                          <el-tooltip
                            v-if="resolveSwapHealth(card)"
                            :content="resolveSwapHealth(card).tooltip"
                            placement="top"
                            :show-after="160"
                          >
                            <span
                              class="delta-pill swap-health-pill cursor-help"
                              :class="`tone-${resolveSwapHealth(card).badgeTone}`"
                            >
                              {{ resolveSwapHealth(card).badgeText }}
                            </span>
                          </el-tooltip>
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

                    <el-button
                      v-if="watchersEyeResults[combo.comboId].recommended.length > 2"
                      link
                      size="small"
                      type="primary"
                      class="alt-btn"
                      @click="toggleGroup(`welive:${combo.comboId}`)"
                    >
                      {{ isExpanded(`welive:${combo.comboId}`)
                        ? `收起其余 ${Math.min(watchersEyeResults[combo.comboId].recommended.length - 2, 4)} 颗在售三相`
                        : `展开其余 ${Math.min(watchersEyeResults[combo.comboId].recommended.length - 2, 4)} 颗在售三相` }}
                    </el-button>
                  </template>
                </div>
              </div>
            </div>
          </div>

          <!-- 珠宝与深渊插槽市集换装 -->
          <div v-if="jewelSlotWeights.length" class="sub-block">
            <div class="sub-block-head">
              <span class="sub-block-title">珠宝与深渊插槽换装（{{ jewelSlotWeights.length }}）</span>
              <span class="section-sub">覆盖已分配普通/星团子珠宝孔与装备深渊插槽，暗金珠宝默认锁槽保护</span>
            </div>
            <div class="slot-grid">
              <div
                v-for="slot in jewelSlotWeights"
                :key="slot.slotName"
                class="slot-card"
                :class="{ 'slot-card--wide': Boolean(tradeResults[slot.slotName]) || isExpanded(`slotcfg:${slot.slotName}`) }"
              >
                <div class="slot-card-top">
                  <div class="slot-info">
                    <strong>{{ jewelSlotDisplayLabel(slot) }}</strong>
                    <span class="slot-item-name">
                      {{ slot.isEmptySocket ? '空置插槽' : (slot.itemNameZh || slot.baseNameZh || slot.itemName || slot.baseName || '已镶嵌') }}
                    </span>
                    <el-tag v-if="slot.isEmptySocket" size="small" type="warning" effect="plain">空孔</el-tag>
                    <el-tag v-if="slot.jewelCategory === 'abyss'" size="small" type="info" effect="plain">深渊珠宝</el-tag>
                    <el-tag
                      v-if="slot.jewelCategory === 'abyss' && Number(slot.socketEffectPct) > 100"
                      size="small"
                      type="success"
                      effect="plain"
                    >
                      效果 ×{{ slot.socketEffectPct }}%
                    </el-tag>
                    <el-tooltip
                      v-if="slot.jewelLocked"
                      :content="slot.uniqueMechanicReason || '暗金珠宝默认锁槽保护，防止破坏核心机制'"
                      placement="top"
                    >
                      <el-tag size="small" type="warning" effect="plain" class="cursor-help">暗金锁槽</el-tag>
                    </el-tooltip>
                  </div>
                  <div class="slot-actions">
                    <el-button
                      size="small"
                      type="primary"
                      plain
                      :loading="store.tradeScanningSlot === slot.slotName"
                      :disabled="slot.jewelLocked || Boolean(store.hasActiveTask)"
                      @click="store.scanTradeSlot(slot.slotName)"
                    >
                      {{ slot.jewelLocked ? '已锁槽保护' : (tradeResults[slot.slotName] ? '重新试算市集' : '市集寻装') }}
                    </el-button>
                  </div>
                </div>

                <div class="slot-meta-line">
                  <span v-if="!slot.jewelLocked && resolveSlotGap(slot)">
                    <span v-if="slotGapItems(slot).length" class="gap-warn">
                      脱装缺口：{{ slotGapItems(slot).join(' · ') }}
                    </span>
                    <span v-else class="gap-ok">替换无硬缺口</span>
                  </span>
                  <span v-if="!slot.jewelLocked" class="slot-potential">换装潜力 {{ slot.potentialScore }}</span>
                  <span v-else class="section-sub">{{ slot.isWatchersEye ? '请在上方守望之眼模块寻优' : '核心暗金珠宝保护中' }}</span>
                  <el-button
                    v-if="!slot.jewelLocked && (slot.statWeights?.length || slot.currentMods?.length)"
                    link
                    size="small"
                    type="info"
                    @click="toggleGroup(`slotcfg:${slot.slotName}`)"
                  >
                    {{ isExpanded(`slotcfg:${slot.slotName}`) ? '收起词缀条件' : `词缀权重与必留 (${retainedListForSlot(slot).length})` }}
                  </el-button>
                </div>

                <div v-if="!slot.jewelLocked && isExpanded(`slotcfg:${slot.slotName}`)" class="slot-config-box">
                  <div v-if="slot.statWeights?.length" class="weight-tags">
                    <span class="weight-caption">PoB 最高收益词缀：</span>
                    <el-tag v-for="w in slot.statWeights.slice(0, 5)" :key="w.id" size="small" type="info" effect="plain">
                      {{ w.label }} (+{{ w.gainScore }})
                    </el-tag>
                  </div>
                  <div v-if="slot.currentMods?.length" class="retain-box">
                    <div class="retain-header">
                      <div class="retain-header-left">
                        <span class="retain-caption">保留当前珠宝词缀：</span>
                        <el-tag size="small" :type="retainedListForSlot(slot).length ? 'warning' : 'info'" effect="plain">
                          {{ retainedListForSlot(slot).length ? `已锁定 ${retainedListForSlot(slot).length} 条` : '不限词缀' }}
                        </el-tag>
                      </div>
                      <div class="retain-header-actions">
                        <el-button v-if="retainedListForSlot(slot).length" link size="small" @click="store.clearRetainedMods(slot)">
                          清空锁定
                        </el-button>
                      </div>
                    </div>
                    <div class="retain-mod-list">
                      <div
                        v-for="mod in sortedCurrentMods(slot)"
                        :key="mod.modKey"
                        class="retain-mod-chip"
                        :class="{ active: isModRetained(slot, mod.modKey), disabled: !mod.queryable }"
                        :title="mod.queryable ? mod.textEn : `${mod.textEn}（暂不支持官方市集直接筛选）`"
                      >
                        <el-checkbox
                          :model-value="isModRetained(slot, mod.modKey)"
                          :disabled="!mod.queryable"
                          size="small"
                          class="retain-mod-checkbox"
                          @change="() => mod.queryable && store.toggleRetainedMod(slot, mod)"
                        >
                          <span class="retain-mod-text">{{ mod.textZh }}</span>
                        </el-checkbox>
                      </div>
                    </div>
                  </div>
                </div>

                <div v-if="tradeResults[slot.slotName]" class="trade-result-box">
                  <div class="trade-result-meta">
                    <span v-if="tradeResults[slot.slotName].staleForSortMode">
                      旧版市集缓存已失效（需重新扫描）
                    </span>
                    <span v-else>
                      <template v-if="tradeResults[slot.slotName].budgetDivine != null">
                        预算 ≤{{ tradeResults[slot.slotName].budgetDivine }}D ·
                      </template>
                      匹配 {{ tradeResults[slot.slotName].totalMatched }} 颗 · 通过 {{ tradeResults[slot.slotName].recommended.length }} 颗
                    </span>
                    <el-button
                      v-if="!tradeResults[slot.slotName].staleForSortMode && tradeResults[slot.slotName].officialSearchUrl"
                      link
                      size="small"
                      type="primary"
                      @click="openTrade(tradeResults[slot.slotName].officialSearchUrl)"
                    >
                      打开官方市集筛选页
                    </el-button>
                  </div>
                  <div v-if="tradeResults[slot.slotName].staleForSortMode" class="empty-mini">
                    {{ tradeResults[slot.slotName].staleReason || '旧版缓存缺少该排序模式的完整候选变体，请点击「重新试算市集」更新。' }}
                  </div>
                  <div v-else-if="!tradeResults[slot.slotName].recommended.length" class="empty-mini">
                    当前预算与硬约束下暂未找到更优的在售珠宝。
                  </div>
                  <template v-else>
                    <div
                      v-for="(card, idx) in visibleTradeCards(slot.slotName)"
                      :key="card.id"
                      class="compact-card"
                      :class="{ selected: store.selectedIds.has(card.id), 'alt-card': idx > 0 }"
                    >
                      <div class="compact-card-left">
                        <el-checkbox :model-value="store.selectedIds.has(card.id)" @change="() => store.toggleSelectCard(card)" />
                        <span class="summary-chip" :class="idx === 0 ? 'ok' : ''">{{ idx === 0 ? '首选' : '备选' }}</span>
                        <div class="compact-card-body">
                          <div class="compact-card-title">
                            {{ card.title }}
                            <span class="price-inline">{{ cardCostLabel(card) || card.priceText }}</span>
                            <span v-if="card.instantBuyout" class="instant-inline">一口价</span>
                            <el-tooltip
                              v-if="resolveRoiInfo(card, tradeResults[slot.slotName]?.dcRate)"
                              :content="resolveRoiInfo(card, tradeResults[slot.slotName]?.dcRate).tooltip"
                              placement="top"
                              :show-after="180"
                            >
                              <span
                                class="roi-badge cursor-help"
                                :class="{ 'roi-badge--hot': resolveRoiInfo(card, tradeResults[slot.slotName]?.dcRate).isHot }"
                              >
                                {{ resolveRoiInfo(card, tradeResults[slot.slotName]?.dcRate).shortText }}
                              </span>
                            </el-tooltip>
                          </div>
                          <div class="item-mods">
                            <span
                              v-for="(m, mIdx) in (card.mods || []).slice(0, 5)"
                              :key="mIdx"
                              class="mod-chip"
                              :class="modChipClass(m)"
                            >{{ m }}</span>
                          </div>
                          <div v-if="resolveSwapHealth(card)?.riskLines?.length" class="swap-risk-list">
                            <div
                              v-for="(line, rIdx) in resolveSwapHealth(card).riskLines"
                              :key="rIdx"
                              class="swap-risk-line"
                              :class="`tone-${line.tone}`"
                            >
                              {{ line.text }}
                            </div>
                          </div>
                        </div>
                      </div>
                      <div class="compact-card-right">
                        <div class="delta-group">
                          <span class="delta-pill" :class="deltaClass(card.delta?.dpsPct)">DPS {{ fmtPct(card.delta?.dpsPct) }}</span>
                          <span
                            v-if="card.delta?.ehpAsymptotic && Math.abs(Number(card.delta?.physMaxHitPct) || 0) >= 0.05"
                            class="delta-pill"
                            :class="deltaClass(card.delta?.physMaxHitPct)"
                          >
                            物理一击 {{ fmtPct(card.delta?.physMaxHitPct) }}
                          </span>
                          <span
                            v-if="card.delta?.ehpAsymptotic && Math.abs(Number(card.delta?.eleMaxHitPct) || 0) >= 0.05"
                            class="delta-pill"
                            :class="deltaClass(card.delta?.eleMaxHitPct)"
                          >
                            元素一击 {{ fmtPct(card.delta?.eleMaxHitPct) }}
                          </span>
                          <el-tooltip
                            v-if="card.delta?.ehpAsymptotic"
                            :content="formatAsymptoticEhpTooltip(card.delta)"
                            placement="top"
                            :show-after="160"
                          >
                            <span
                              class="delta-pill cursor-help"
                              :class="deltaClass(resolveDisplayEhpPct(card.delta))"
                            >
                              EHP {{ fmtPct(resolveDisplayEhpPct(card.delta)) }}
                            </span>
                          </el-tooltip>
                          <span v-else class="delta-pill" :class="deltaClass(card.delta?.ehpPct)">EHP {{ fmtPct(card.delta?.ehpPct) }}</span>
                          <el-tooltip
                            v-if="resolveMinionDelta(card)"
                            placement="top"
                            :show-after="160"
                          >
                            <template #content>
                              <div style="white-space: pre-line; line-height: 1.5; max-width: 320px;">{{ resolveMinionDelta(card).tooltip }}</div>
                            </template>
                            <span
                              class="delta-pill swap-health-pill cursor-help"
                              :class="`tone-${resolveMinionDelta(card).tone}`"
                            >
                              {{ resolveMinionDelta(card).text }}
                            </span>
                          </el-tooltip>
                          <el-tooltip
                            v-if="resolveSwapHealth(card)"
                            :content="resolveSwapHealth(card).tooltip"
                            placement="top"
                            :show-after="160"
                          >
                            <span
                              class="delta-pill swap-health-pill cursor-help"
                              :class="`tone-${resolveSwapHealth(card).badgeTone}`"
                            >
                              {{ resolveSwapHealth(card).badgeText }}
                            </span>
                          </el-tooltip>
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
                    <el-button
                      v-if="tradeResults[slot.slotName].recommended.length > 1"
                      link
                      size="small"
                      type="primary"
                      class="alt-btn"
                      @click="toggleGroup(`trade:${slot.slotName}`)"
                    >
                      {{ isExpanded(`trade:${slot.slotName}`)
                        ? `收起其余 ${Math.min(tradeResults[slot.slotName].recommended.length - 1, 5)} 颗备选珠宝`
                        : `展开其余 ${Math.min(tradeResults[slot.slotName].recommended.length - 1, 5)} 颗备选珠宝` }}
                    </el-button>
                  </template>
                </div>
              </div>
            </div>
          </div>

          <!-- 市集换装试算工作台 -->
          <div class="sub-block">
            <div class="trade-toolbar">
              <div class="trade-toolbar-left">
                <el-button
                  type="primary"
                  size="small"
                  :loading="store.tradeScanningTop"
                  :disabled="Boolean(store.hasActiveTask && !store.tradeScanningTop)"
                  @click="store.scanTradeTop()"
                >
                  <el-icon v-if="!store.tradeScanningTop"><Search /></el-icon>
                  <span>一键扫描 Top 3 潜力槽位</span>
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
                <el-radio-group
                  :model-value="store.sortMode"
                  size="small"
                  class="trade-sort-switch"
                  @update:model-value="store.setSortMode"
                >
                  <el-radio-button value="max_upgrade">极限提升</el-radio-button>
                  <el-radio-button value="value_per_divine">每 D 性价比</el-radio-button>
                </el-radio-group>
                <el-checkbox v-model="showIntercepted" size="small">显示被硬约束拦截的潜在好胚子</el-checkbox>
              </div>
              <div
                v-if="store.progressText && (store.tradeScanningSlot || store.tradeScanningTop)"
                class="trade-toolbar-status"
                role="status"
                aria-live="polite"
              >
                <span class="scan-status" :title="store.progressText">
                  {{ store.progressText }}
                </span>
              </div>
            </div>

            <el-alert v-if="store.tradeError" :title="store.tradeError" type="error" :closable="false" show-icon />

            <div class="slot-grid">
              <div
                v-for="slot in slotWeights"
                :key="slot.slotName"
                class="slot-card"
                :class="{ 'slot-card--wide': Boolean(tradeResults[slot.slotName]) || isExpanded(`slotcfg:${slot.slotName}`) }"
              >
                <div class="slot-card-top">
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
                      <el-tag v-else size="small" type="success" effect="plain">暗金（可替换）</el-tag>
                    </template>
                  </div>
                  <div class="slot-actions">
                    <el-button
                      size="small"
                      type="primary"
                      plain
                      :loading="store.tradeScanningSlot === slot.slotName"
                      :disabled="Boolean(store.hasActiveTask)"
                      @click="store.scanTradeSlot(slot.slotName)"
                    >
                      {{ tradeResults[slot.slotName] ? '重新试算市集' : '市集寻装' }}
                    </el-button>
                  </div>
                </div>

                <!-- 脱装缺口 + 潜力分 + 词缀配置开关 -->
                <div class="slot-meta-line">
                  <span v-if="resolveSlotGap(slot)">
                    <span v-if="slotGapItems(slot).length" class="gap-warn">
                      脱装缺口：{{ slotGapItems(slot).join(' · ') }}
                    </span>
                    <span v-else class="gap-ok">脱装无硬缺口</span>
                  </span>
                  <span class="slot-potential">换装潜力 {{ slot.potentialScore }}</span>
                  <el-button
                    v-if="slot.statWeights?.length || slot.currentMods?.length"
                    link
                    size="small"
                    type="info"
                    @click="toggleGroup(`slotcfg:${slot.slotName}`)"
                  >
                    {{ isExpanded(`slotcfg:${slot.slotName}`) ? '收起词缀条件' : `词缀权重与必留 (${retainedListForSlot(slot).length})` }}
                  </el-button>
                </div>

                <!-- 可折叠的词缀权重与保留词缀配置 -->
                <div v-if="isExpanded(`slotcfg:${slot.slotName}`)" class="slot-config-box">
                  <div v-if="slot.statWeights?.length" class="weight-tags">
                    <span class="weight-caption">PoB 最高收益词缀：</span>
                    <el-tag v-for="w in slot.statWeights.slice(0, 5)" :key="w.id" size="small" type="info" effect="plain">
                      {{ w.label }} (+{{ w.gainScore }})
                    </el-tag>
                  </div>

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
                          条件已变更，请重新试算市集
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
                      >
                        <el-checkbox
                          :model-value="isModRetained(slot, mod.modKey)"
                          :disabled="!mod.queryable"
                          size="small"
                          class="retain-mod-checkbox"
                          @change="() => mod.queryable && store.toggleRetainedMod(slot, mod)"
                        >
                          <span v-if="modSourceBadge(mod)" class="retain-source-badge">{{ modSourceBadge(mod) }}</span>
                          <span class="retain-mod-text">{{ mod.textZh }}</span>
                          <span v-if="mod.recommendedRetain && mod.retainReason" class="retain-reason-badge">{{ mod.retainReason }}</span>
                        </el-checkbox>
                        <span
                          v-if="isModRetained(slot, mod.modKey) && mod.hasValue"
                          class="retain-min-wrap"
                          @click.stop
                        >
                          <span class="retain-min-op">≥</span>
                          <el-input-number
                            class="retain-min-input"
                            size="small"
                            :controls="false"
                            :model-value="getRetainedMin(slot, mod.modKey)"
                            placeholder="不限"
                            @update:model-value="val => onRetainedMinInput(slot, mod.modKey, val)"
                          />
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <!-- 当前装备低成本自改对照条（与市集买成品同屏比价） -->
                <div
                  v-if="selfCraftForSlot(slot.slotName)"
                  class="self-craft-compare-bar"
                  :class="{ selected: store.selectedIds.has(selfCraftForSlot(slot.slotName).id) }"
                >
                  <div class="self-craft-left">
                    <el-checkbox
                      :model-value="store.selectedIds.has(selfCraftForSlot(slot.slotName).id)"
                      @change="() => store.toggleSelectCard(selfCraftForSlot(slot.slotName))"
                    />
                    <span class="self-craft-tag">当前装备自改</span>
                    <div class="self-craft-text">
                      <span class="self-craft-main">
                        <strong>{{ selfCraftForSlot(slot.slotName).costDisplayText || '低成本' }}</strong> 改造：{{ selfCraftStepsText(selfCraftForSlot(slot.slotName)) }}
                      </span>
                    </div>
                  </div>
                  <div class="self-craft-right">
                    <div class="delta-group">
                      <span
                        v-if="Math.abs(Number(selfCraftForSlot(slot.slotName).delta?.dpsPct) || 0) >= 0.05"
                        class="delta-pill"
                        :class="deltaClass(selfCraftForSlot(slot.slotName).delta?.dpsPct)"
                      >
                        DPS {{ fmtPct(selfCraftForSlot(slot.slotName).delta?.dpsPct) }}
                      </span>
                      <span
                        v-if="Math.abs(Number(selfCraftForSlot(slot.slotName).delta?.ehpPct) || 0) >= 0.05"
                        class="delta-pill"
                        :class="deltaClass(selfCraftForSlot(slot.slotName).delta?.ehpPct)"
                      >
                        EHP {{ fmtPct(selfCraftForSlot(slot.slotName).delta?.ehpPct) }}
                      </span>
                      <el-tooltip
                        v-if="resolveSwapHealth(selfCraftForSlot(slot.slotName))"
                        :content="resolveSwapHealth(selfCraftForSlot(slot.slotName)).tooltip"
                        placement="top"
                        :show-after="160"
                      >
                        <span
                          class="delta-pill swap-health-pill cursor-help"
                          :class="`tone-${resolveSwapHealth(selfCraftForSlot(slot.slotName)).badgeTone}`"
                        >
                          {{ resolveSwapHealth(selfCraftForSlot(slot.slotName)).badgeText }}
                        </span>
                      </el-tooltip>
                    </div>
                    <el-tooltip
                      v-if="resolveRoiInfo(selfCraftForSlot(slot.slotName))"
                      :content="resolveRoiInfo(selfCraftForSlot(slot.slotName)).tooltip"
                      placement="top"
                      :show-after="180"
                    >
                      <span
                        class="roi-badge cursor-help"
                        :class="{ 'roi-badge--hot': resolveRoiInfo(selfCraftForSlot(slot.slotName)).isHot }"
                      >
                        {{ resolveRoiInfo(selfCraftForSlot(slot.slotName)).shortText }}
                      </span>
                    </el-tooltip>
                  </div>
                </div>

                <!-- 已扫描的市集在售挂单验算结果 -->
                <div v-if="tradeResults[slot.slotName]" class="trade-result-box">
                  <div class="trade-result-meta">
                    <span v-if="tradeResults[slot.slotName].staleForSortMode">
                      旧版市集缓存已失效（需重新扫描）
                    </span>
                    <span v-else>
                      <template v-if="tradeResults[slot.slotName].budgetDivine != null">
                        预算 ≤{{ tradeResults[slot.slotName].budgetDivine }}D ·
                      </template>
                      匹配 {{ tradeResults[slot.slotName].totalMatched }} 件 · 通过 {{ tradeResults[slot.slotName].recommended.length }} 件
                      <template v-if="tradeResults[slot.slotName].intercepted.length">
                        · 拦截 {{ tradeResults[slot.slotName].intercepted.length }} 件
                      </template>
                    </span>
                    <div v-if="!tradeResults[slot.slotName].staleForSortMode" class="trade-meta-actions">
                      <el-button
                        v-if="tradeResults[slot.slotName].diagnostics"
                        link
                        size="small"
                        type="info"
                        @click="toggleGroup(`diag:${slot.slotName}`)"
                      >
                        {{ isExpanded(`diag:${slot.slotName}`) ? '收起检索诊断' : '检索诊断' }}
                      </el-button>
                      <el-button link size="small" type="primary" @click="openTrade(tradeResults[slot.slotName].officialSearchUrl)">
                        打开官方市集筛选页
                      </el-button>
                    </div>
                  </div>

                  <div
                    v-if="!tradeResults[slot.slotName].staleForSortMode && tradeResults[slot.slotName].diagnostics && isExpanded(`diag:${slot.slotName}`)"
                    class="diag-panel"
                  >
                    <div class="diag-line">
                      多路召回：
                      <template
                        v-for="(route, rIdx) in tradeResults[slot.slotName].diagnostics.routes || []"
                        :key="`${route.key}-${rIdx}`"
                      >
                        <button
                          v-if="route.searchUrl"
                          type="button"
                          class="diag-route-chip diag-route-chip--link"
                          title="点击在官方市集查看该路由筛选页"
                          @click="openTrade(route.searchUrl)"
                        >
                          {{ route.label || route.key }}（匹配 {{ route.totalMatched ?? 0 }} / 通过 {{ route.passed ?? 0 }}）↗
                        </button>
                        <span
                          v-else
                          class="diag-route-chip"
                        >
                          {{ route.label || route.key }}（匹配 {{ route.totalMatched ?? 0 }} / 通过 {{ route.passed ?? 0 }}）
                        </span>
                      </template>
                    </div>
                    <div v-if="tradeResults[slot.slotName].diagnostics.violationSummary?.length" class="diag-line">
                      主要拦截：
                      <span
                        v-for="v in tradeResults[slot.slotName].diagnostics.violationSummary.slice(0, 5)"
                        :key="v.code"
                        class="diag-violation-chip"
                      >
                        {{ v.label }} ×{{ v.count }}
                      </span>
                    </div>
                  </div>

                  <div v-if="tradeResults[slot.slotName].staleForSortMode" class="empty-mini">
                    {{ tradeResults[slot.slotName].staleReason || '旧版缓存缺少该排序模式的完整候选变体，请点击「重新试算市集」更新。' }}
                  </div>
                  <div v-else-if="!tradeResults[slot.slotName].recommended.length" class="empty-mini">
                    当前预算、必留词缀与硬约束下暂未找到比现有装备更优的在售方案；可放宽保留词缀、提高预算或勾选显示被拦截胚子。
                  </div>

                  <template v-else>
                    <div
                      v-for="(card, idx) in visibleTradeCards(slot.slotName)"
                      :key="card.id"
                      class="compact-card"
                      :class="{ selected: store.selectedIds.has(card.id), 'alt-card': idx > 0, 'tradeoff-card': isSoftTradeoff(card) }"
                    >
                      <div class="compact-card-left">
                        <el-checkbox :model-value="store.selectedIds.has(card.id)" @change="() => store.toggleSelectCard(card)" />
                        <span class="summary-chip" :class="idx === 0 ? 'ok' : ''">{{ idx === 0 ? '首选' : '备选' }}</span>
                        <div class="compact-card-body">
                          <div class="compact-card-title">
                            {{ card.title }}
                            <span class="price-inline">{{ cardCostLabel(card) || card.priceText }}</span>
                            <span v-if="card.instantBuyout" class="instant-inline">一口价</span>
                            <el-tooltip
                              v-if="resolveRoiInfo(card, tradeResults[slot.slotName]?.dcRate)"
                              :content="resolveRoiInfo(card, tradeResults[slot.slotName]?.dcRate).tooltip"
                              placement="top"
                              :show-after="180"
                            >
                              <span
                                class="roi-badge cursor-help"
                                :class="{ 'roi-badge--hot': resolveRoiInfo(card, tradeResults[slot.slotName]?.dcRate).isHot }"
                              >
                                {{ resolveRoiInfo(card, tradeResults[slot.slotName]?.dcRate).shortText }}
                              </span>
                            </el-tooltip>
                          </div>
                          <div v-if="card.craftingSteps?.length" class="craft-steps-row">
                            <span class="craft-steps-caption">需手动改造：</span>
                            <span
                              v-for="(step, sIdx) in card.craftingSteps"
                              :key="sIdx"
                              class="craft-step-chip"
                              :class="craftStepTypeClass(step)"
                              :title="craftStepTooltip(step)"
                            >
                              <span class="craft-step-dot" aria-hidden="true" />
                              <span>{{ step.label }}</span>
                            </span>
                          </div>
                          <div class="item-mods">
                            <span
                              v-for="(m, mIdx) in (card.mods || []).slice(0, 5)"
                              :key="mIdx"
                              class="mod-chip"
                              :class="modChipClass(m)"
                              :title="isCraftedModLine(m) ? '装备当前已附带的工艺台词缀（可按需洗除或替换）' : ''"
                            >{{ m }}</span>
                          </div>
                          <div v-if="card.warnings?.length" class="warn-line">{{ card.warnings.join('；') }}</div>
                          <div v-if="resolveSwapHealth(card)?.riskLines?.length" class="swap-risk-list">
                            <div
                              v-for="(line, rIdx) in resolveSwapHealth(card).riskLines"
                              :key="rIdx"
                              class="swap-risk-line"
                              :class="`tone-${line.tone}`"
                            >
                              {{ line.text }}
                            </div>
                          </div>
                        </div>
                      </div>
                      <div class="compact-card-right">
                        <div class="delta-group">
                          <span class="delta-pill" :class="deltaClass(card.delta?.dpsPct)">DPS {{ fmtPct(card.delta?.dpsPct) }}</span>
                          <span
                            v-if="card.delta?.ehpAsymptotic && Math.abs(Number(card.delta?.physMaxHitPct) || 0) >= 0.05"
                            class="delta-pill"
                            :class="deltaClass(card.delta?.physMaxHitPct)"
                          >
                            物理一击 {{ fmtPct(card.delta?.physMaxHitPct) }}
                          </span>
                          <span
                            v-if="card.delta?.ehpAsymptotic && Math.abs(Number(card.delta?.eleMaxHitPct) || 0) >= 0.05"
                            class="delta-pill"
                            :class="deltaClass(card.delta?.eleMaxHitPct)"
                          >
                            元素一击 {{ fmtPct(card.delta?.eleMaxHitPct) }}
                          </span>
                          <el-tooltip
                            v-if="card.delta?.ehpAsymptotic"
                            :content="formatAsymptoticEhpTooltip(card.delta)"
                            placement="top"
                            :show-after="160"
                          >
                            <span
                              class="delta-pill cursor-help"
                              :class="deltaClass(resolveDisplayEhpPct(card.delta))"
                            >
                              EHP {{ fmtPct(resolveDisplayEhpPct(card.delta)) }}
                            </span>
                          </el-tooltip>
                          <span v-else class="delta-pill" :class="deltaClass(card.delta?.ehpPct)">EHP {{ fmtPct(card.delta?.ehpPct) }}</span>
                          <el-tooltip
                            v-if="resolveMinionDelta(card)"
                            placement="top"
                            :show-after="160"
                          >
                            <template #content>
                              <div style="white-space: pre-line; line-height: 1.5; max-width: 320px;">{{ resolveMinionDelta(card).tooltip }}</div>
                            </template>
                            <span
                              class="delta-pill swap-health-pill cursor-help"
                              :class="`tone-${resolveMinionDelta(card).tone}`"
                            >
                              {{ resolveMinionDelta(card).text }}
                            </span>
                          </el-tooltip>
                          <el-tooltip
                            v-if="resolveSwapHealth(card)"
                            :content="resolveSwapHealth(card).tooltip"
                            placement="top"
                            :show-after="160"
                          >
                            <span
                              class="delta-pill swap-health-pill cursor-help"
                              :class="`tone-${resolveSwapHealth(card).badgeTone}`"
                            >
                              {{ resolveSwapHealth(card).badgeText }}
                            </span>
                          </el-tooltip>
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

                    <el-button
                      v-if="tradeResults[slot.slotName].recommended.length > 1"
                      link
                      size="small"
                      type="primary"
                      class="alt-btn"
                      @click="toggleGroup(`trade:${slot.slotName}`)"
                    >
                      {{ isExpanded(`trade:${slot.slotName}`)
                        ? `收起其余 ${Math.min(tradeResults[slot.slotName].recommended.length - 1, 5)} 件备选挂单`
                        : `展开其余 ${Math.min(tradeResults[slot.slotName].recommended.length - 1, 5)} 件备选挂单` }}
                    </el-button>
                  </template>

                  <template v-if="showIntercepted && tradeResults[slot.slotName].intercepted.length">
                    <div class="intercepted-title">被硬约束拦截的潜在好胚子（需其他部位/工艺台补齐缺口）</div>
                    <div
                      v-for="card in tradeResults[slot.slotName].intercepted.slice(0, 4)"
                      :key="card.id"
                      class="compact-card intercepted"
                      :class="{ selected: store.selectedIds.has(card.id) }"
                    >
                      <div class="compact-card-left">
                        <el-checkbox :model-value="store.selectedIds.has(card.id)" @change="() => store.toggleSelectCard(card)" />
                        <span class="summary-chip danger">已拦截</span>
                        <div class="compact-card-body">
                          <div class="compact-card-title">
                            {{ card.title }} <span class="price-inline">{{ card.priceText }}</span>
                          </div>
                          <div class="violation-line">拦截原因：{{ card.violations.map(v => v.message).join('；') }}</div>
                          <div v-if="resolveSwapHealth(card)?.riskLines?.length" class="swap-risk-list">
                            <div
                              v-for="(line, rIdx) in resolveSwapHealth(card).riskLines"
                              :key="rIdx"
                              class="swap-risk-line"
                              :class="`tone-${line.tone}`"
                            >
                              {{ line.text }}
                            </div>
                          </div>
                        </div>
                      </div>
                      <div class="compact-card-right">
                        <div class="delta-group">
                          <span class="delta-pill" :class="deltaClass(card.delta?.dpsPct)">DPS {{ fmtPct(card.delta?.dpsPct) }}</span>
                          <span
                            v-if="card.delta?.ehpAsymptotic && Math.abs(Number(card.delta?.physMaxHitPct) || 0) >= 0.05"
                            class="delta-pill"
                            :class="deltaClass(card.delta?.physMaxHitPct)"
                          >
                            物理一击 {{ fmtPct(card.delta?.physMaxHitPct) }}
                          </span>
                          <span
                            v-if="card.delta?.ehpAsymptotic && Math.abs(Number(card.delta?.eleMaxHitPct) || 0) >= 0.05"
                            class="delta-pill"
                            :class="deltaClass(card.delta?.eleMaxHitPct)"
                          >
                            元素一击 {{ fmtPct(card.delta?.eleMaxHitPct) }}
                          </span>
                          <el-tooltip
                            v-if="card.delta?.ehpAsymptotic"
                            :content="formatAsymptoticEhpTooltip(card.delta)"
                            placement="top"
                            :show-after="160"
                          >
                            <span
                              class="delta-pill cursor-help"
                              :class="deltaClass(resolveDisplayEhpPct(card.delta))"
                            >
                              EHP {{ fmtPct(resolveDisplayEhpPct(card.delta)) }}
                            </span>
                          </el-tooltip>
                          <span v-else class="delta-pill" :class="deltaClass(card.delta?.ehpPct)">EHP {{ fmtPct(card.delta?.ehpPct) }}</span>
                          <el-tooltip
                            v-if="resolveMinionDelta(card)"
                            placement="top"
                            :show-after="160"
                          >
                            <template #content>
                              <div style="white-space: pre-line; line-height: 1.5; max-width: 320px;">{{ resolveMinionDelta(card).tooltip }}</div>
                            </template>
                            <span
                              class="delta-pill swap-health-pill cursor-help"
                              :class="`tone-${resolveMinionDelta(card).tone}`"
                            >
                              {{ resolveMinionDelta(card).text }}
                            </span>
                          </el-tooltip>
                          <el-tooltip
                            v-if="resolveSwapHealth(card)"
                            :content="resolveSwapHealth(card).tooltip"
                            placement="top"
                            :show-after="160"
                          >
                            <span
                              class="delta-pill swap-health-pill cursor-help"
                              :class="`tone-${resolveSwapHealth(card).badgeTone}`"
                            >
                              {{ resolveSwapHealth(card).badgeText }}
                            </span>
                          </el-tooltip>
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
          </div>

          <!-- 参考 PoB 三步走抄作业执行路线（仅导入参考构筑时展示） -->
          <div v-if="referenceDiff" class="sub-block ref-roadmap-section">
            <div class="sub-block-head ref-roadmap-head">
              <div class="ref-head-left">
                <span class="sub-block-title">参考 PoB 分步抄作业路线（{{ referenceDiff.items.length }}）</span>
                <span class="section-sub">
                  目标：Lv.{{ referenceDiff.referenceSummary.level }} {{ referenceDiff.referenceSummary.ascendClassNameZh || referenceDiff.referenceSummary.classNameZh }} ·
                  整体差距 DPS {{ fmtPct(referenceDiff.dpsGapPct) }} · EHP {{ fmtPct(referenceDiff.ehpGapPct) }}
                </span>
              </div>
              <div v-if="referenceRoadmapCounts" class="ref-head-chips">
                <span class="summary-chip ok">立即可抄 {{ referenceRoadmapCounts.quickWins }}</span>
                <span class="summary-chip info">
                  主力单件 {{ referenceRoadmapCounts.soloUpgrades }}
                  <template v-if="referenceRoadmapCounts.craftRescued > 0">（含 {{ referenceRoadmapCounts.craftRescued }} 工艺自救）</template>
                </span>
                <span class="summary-chip warn">
                  联动/体系 {{ referenceRoadmapCounts.bundleAndSystem }}
                  <template v-if="referenceRoadmapCounts.bundleResolved > 0">（{{ referenceRoadmapCounts.bundleResolved }} 组已配平）</template>
                </span>
              </div>
            </div>

            <div v-if="!referenceDiff.items.length" class="empty-mini">
              当前装备、药剂、珠宝、涂油、主技能宝石与天赋和参考 PoB 基本一致。
            </div>

            <div v-else class="ref-roadmap-steps">
              <div
                v-for="step in referenceRoadmapSteps"
                :key="step.stepKey"
                class="ref-step-block"
              >
                <div class="ref-step-head">
                  <div class="ref-step-title-row">
                    <span class="ref-step-num">{{ step.stepNumber }}</span>
                    <span class="ref-step-title">{{ step.title }}</span>
                    <span class="ref-step-count">{{ step.items.length }} 项</span>
                    <el-tooltip :content="step.subtitle" placement="top" :show-after="200">
                      <span class="ref-step-help cursor-help">说明</span>
                    </el-tooltip>
                  </div>
                  <span v-if="step.stepKey === 'solo_upgrades'" class="ref-step-sort-hint">
                    当前按「{{ store.sortMode === 'value_per_divine' ? '每 D 性价比' : '极限提升' }}」排序
                  </span>
                </div>

                <div v-if="!step.items.length" class="ref-step-empty">
                  {{ referenceStepEmptyText(step.stepKey) }}
                </div>

                <div v-else class="card-list">
                  <div
                    v-for="card in step.items"
                    :key="card.id"
                    class="compact-card ref-roadmap-card"
                    :class="{
                      selected: store.selectedIds.has(card.id),
                      intercepted: !card.passed && !card.bundleSwap?.passed,
                      'is-bundle-resolved': Boolean(card.bundleSwap?.passed)
                    }"
                  >
                    <div class="compact-card-left">
                      <el-checkbox
                        v-if="card.patch || card.bundleSwap?.passed"
                        :model-value="store.selectedIds.has(card.id)"
                        @change="() => store.toggleSelectCard(card)"
                      />
                      <span class="summary-chip info">{{ referenceSubTypeLabel(card) }}</span>
                      <div class="compact-card-body">
                        <div class="compact-card-title">
                          <span>{{ card.title }}</span>
                          <el-tag
                            v-if="card.craftRescued"
                            size="small"
                            type="success"
                            effect="light"
                            disable-transitions
                          >
                            工艺微调后可抄
                          </el-tag>
                          <el-tag
                            v-if="card.bundleSwap?.passed"
                            size="small"
                            type="primary"
                            effect="light"
                            disable-transitions
                          >
                            {{ card.bundleSwap.label }}
                          </el-tag>
                          <span v-if="cardCostLabel(card)" class="price-inline">{{ cardCostLabel(card) }}</span>
                          <el-tooltip
                            v-if="resolveRoiInfo(card)"
                            :content="resolveRoiInfo(card).tooltip"
                            placement="top"
                            :show-after="180"
                          >
                            <span
                              class="roi-badge cursor-help"
                              :class="{ 'roi-badge--hot': resolveRoiInfo(card).isHot }"
                            >
                              {{ resolveRoiInfo(card).shortText }}
                            </span>
                          </el-tooltip>
                        </div>
                        <div v-if="card.subtitle" class="compact-card-sub">{{ card.subtitle }}</div>

                        <!-- 工艺自救微调步骤明细 -->
                        <div v-if="card.craftRescued && card.craftingSteps?.length" class="ref-rescue-row craft-steps-row">
                          <span class="craft-steps-caption">需手动改造：</span>
                          <span
                            v-for="(step, sIdx) in card.craftingSteps"
                            :key="sIdx"
                            class="craft-step-chip"
                            :class="craftStepTypeClass(step)"
                            :title="craftStepTooltip(step)"
                          >
                            <span class="craft-step-dot" aria-hidden="true" />
                            <span>{{ step.label }}</span>
                          </span>
                          <el-tooltip
                            v-if="card.originalViolations?.length"
                            :content="`原单换拦截：${card.originalViolations.map(v => v.message).join('；')}（微调后已全部通过硬约束）`"
                            placement="top"
                            :show-after="200"
                          >
                            <span class="ref-rescue-note cursor-help">原缺口已修复</span>
                          </el-tooltip>
                        </div>

                        <!-- 捆绑配平说明 -->
                        <div v-if="card.bundleSwap?.passed" class="ref-bundle-row">
                          <span class="ref-bundle-note">
                            单换受限，与 {{ card.bundleSwap.partnerLabels.join(' + ') }} 同步更换后通过全部抗性/属性硬约束（勾选即可一键联算）
                          </span>
                          <el-tooltip
                            v-if="card.violations?.length"
                            :content="`单件直接替换缺口：${card.violations.map(v => v.message).join('；')}`"
                            placement="top"
                            :show-after="200"
                          >
                            <span class="ref-step-help cursor-help">单换缺口</span>
                          </el-tooltip>
                        </div>

                        <!-- 未配平剩余缺口明示 -->
                        <div v-if="!card.passed && !card.bundleSwap?.passed" class="violation-line">
                          {{ card.remainingDeficitSummary || (card.violations?.length ? `单件替换缺口：${card.violations.map(v => v.message).join('；')}` : '') }}
                        </div>

                        <div
                          v-if="!card.passed && !card.bundleSwap?.passed && !card.isUnique && card.repairabilityTips?.length"
                          class="repair-line"
                        >
                          可修复提示：{{ card.repairabilityTips.join('；') }}
                        </div>

                        <div v-if="card.warnings?.length && !card.bundleSwap?.passed" class="warn-line">
                          {{ card.warnings.join('；') }}
                        </div>
                        <div
                          v-if="resolveSwapHealth(card.bundleSwap?.passed ? card.bundleSwap : card)?.riskLines?.length"
                          class="swap-risk-list"
                        >
                          <div
                            v-for="(line, rIdx) in resolveSwapHealth(card.bundleSwap?.passed ? card.bundleSwap : card).riskLines"
                            :key="rIdx"
                            class="swap-risk-line"
                            :class="`tone-${line.tone}`"
                          >
                            {{ line.text }}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div class="compact-card-right ref-card-right">
                      <div class="delta-group">
                        <template v-if="card.bundleSwap?.passed">
                          <span class="delta-pill" :class="deltaClass(card.bundleSwap.delta?.dpsPct)">
                            联合 DPS {{ fmtPct(card.bundleSwap.delta?.dpsPct) }}
                          </span>
                          <span class="delta-pill" :class="deltaClass(card.bundleSwap.delta?.ehpPct)">
                            联合 EHP {{ fmtPct(card.bundleSwap.delta?.ehpPct) }}
                          </span>
                          <el-tooltip
                            v-if="resolveSwapHealth(card.bundleSwap)"
                            :content="resolveSwapHealth(card.bundleSwap).tooltip"
                            placement="top"
                            :show-after="160"
                          >
                            <span
                              class="delta-pill swap-health-pill cursor-help"
                              :class="`tone-${resolveSwapHealth(card.bundleSwap).badgeTone}`"
                            >
                              {{ resolveSwapHealth(card.bundleSwap).badgeText }}
                            </span>
                          </el-tooltip>
                        </template>
                        <template v-else-if="isInfoOnlyCard(card)">
                          <span class="delta-pill neu">差异参考</span>
                        </template>
                        <template v-else>
                          <span class="delta-pill" :class="deltaClass(card.delta?.dpsPct)">DPS {{ fmtPct(card.delta?.dpsPct) }}</span>
                          <span class="delta-pill" :class="deltaClass(card.delta?.ehpPct)">EHP {{ fmtPct(card.delta?.ehpPct) }}</span>
                          <el-tooltip
                            v-if="resolveMinionDelta(card)"
                            placement="top"
                            :show-after="160"
                          >
                            <template #content>
                              <div style="white-space: pre-line; line-height: 1.5; max-width: 320px;">{{ resolveMinionDelta(card).tooltip }}</div>
                            </template>
                            <span
                              class="delta-pill swap-health-pill cursor-help"
                              :class="`tone-${resolveMinionDelta(card).tone}`"
                            >
                              {{ resolveMinionDelta(card).text }}
                            </span>
                          </el-tooltip>
                          <el-tooltip
                            v-if="resolveSwapHealth(card)"
                            :content="resolveSwapHealth(card).tooltip"
                            placement="top"
                            :show-after="160"
                          >
                            <span
                              class="delta-pill swap-health-pill cursor-help"
                              :class="`tone-${resolveSwapHealth(card).badgeTone}`"
                            >
                              {{ resolveSwapHealth(card).badgeText }}
                            </span>
                          </el-tooltip>
                        </template>
                      </div>

                      <el-tooltip
                        v-if="card.tradeSearch?.queryable"
                        :content="referenceTradeTooltip(card)"
                        placement="top"
                        :show-after="220"
                      >
                        <el-button
                          size="small"
                          plain
                          :type="card.tradeSearch.kind === 'unique' ? 'primary' : 'default'"
                          :loading="openingRefTradeId === card.id"
                          @click="handleOpenReferenceTrade(card)"
                        >
                          <el-icon><Search /></el-icon>
                          <span>{{ card.tradeSearch.buttonLabel }}</span>
                        </el-button>
                      </el-tooltip>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          </div>
        </el-collapse-item>
      </div>
    </el-collapse>

    <PassiveTreeLocatorDialog
      v-model:visible="locatorVisible"
      :card="locatorCard"
      :tree-map="passiveTreeMap"
    />
  </div>
</template>

<script setup>
import { computed, nextTick, reactive, ref } from 'vue'
import { Aim, ArrowDown, Box, Check, Lightning, Lock, Search, Warning } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { electronApi } from '@/api/electron.js'
import {
  buildTopPriorityActions,
  compareCardsBySortMode,
  filterAwakenedGemCards,
  filterPassiveCardsForLevel,
  groupRecommendations,
  hasCompleteSortModeVariants,
  isMaxLevelCharacter,
  partitionDiagnosticsByGroup,
  projectTradeResultsForSortMode,
  resolveActiveLevelUpCard,
  resolveCardRoiDisplay,
  resolveTradeSlotResultForSortMode,
  resolveUpgradeDisplayMeta,
  slotLabel
} from '../../../shared/pobAdvisor.js'
import { usePobAdvisorStore } from './advisorStore.js'
import PassiveTreeLocatorDialog from './PassiveTreeLocatorDialog.vue'
import { formatMinionDeltaBadge, formatSwapHealthDisplay } from './swapHealthDisplay.js'

const store = usePobAdvisorStore()
const defenseGroupRef = ref(null)
const offenseGroupRef = ref(null)
const equipmentGroupRef = ref(null)
const showIntercepted = ref(false)
const showDefenseOk = ref(false)
const openGroups = reactive({
  defense: false,
  offense: false,
  equipment: false
})
const activeGroupNames = computed({
  get: () => ['defense', 'offense', 'equipment'].filter(key => openGroups[key]),
  set: (names) => {
    const list = Array.isArray(names) ? names : []
    openGroups.defense = list.includes('defense')
    openGroups.offense = list.includes('offense')
    openGroups.equipment = list.includes('equipment')
  }
})
const expandedGroups = reactive({})
const locatorVisible = ref(false)
const locatorCard = ref(null)
const travellingCardId = ref('')
const openingRefTradeId = ref('')
const watchersEyeTab = ref('double')

const report = computed(() => store.report)
const metrics = computed(() => report.value?.snapshot?.metrics || {})
const diagnostics = computed(() => report.value?.diagnostics || { healthScore: 100, criticalCount: 0, warningCount: 0, findings: [] })
const resistanceProfile = computed(() => diagnostics.value?.resistanceProfile || null)
const activeMechanics = computed(() =>
  (diagnostics.value?.mechanics && diagnostics.value.mechanics.length)
    ? diagnostics.value.mechanics
    : (resistanceProfile.value?.mechanics || [])
)
const characterLevel = computed(() => report.value?.snapshot?.summary?.level)
const isMaxLevel = computed(() => isMaxLevelCharacter(characterLevel.value))

const topActions = computed(() => buildTopPriorityActions(report.value, 3, { sortMode: store.sortMode }))
const topActionsHeadingCount = computed(() =>
  topActions.value.length > 0 && topActions.value.length < 3 ? topActions.value.length : 3
)
const resolvedTopActions = computed(() =>
  topActions.value.map(item => {
    if (item.kind !== 'upgrade' || !item.isLevelUpGroup) {
      return {
        ...item,
        activeCard: item.card || null,
        isMergedLevelUp: false,
        levelUpOptions: []
      }
    }
    const options = Array.isArray(item.options) && item.options.length
      ? item.options
      : (item.card ? [item.card] : [])
    const activeCard = resolveActiveLevelUpCard(options, store.activeLevelUpOptionId) || item.card
    const meta = resolveUpgradeDisplayMeta(activeCard)
    return {
      ...item,
      activeCard,
      isMergedLevelUp: options.length >= 2,
      levelUpOptions: options,
      categoryLabel: meta.categoryLabel,
      costLabel: meta.costLabel,
      title: activeCard?.title || item.title,
      desc: activeCard?.subtitle || item.desc,
      dpsPct: Number(activeCard?.delta?.dpsPct) || 0,
      ehpPct: Number(activeCard?.delta?.ehpPct) || 0,
      selectable: Boolean(activeCard?.patch)
    }
  })
)
const partitionedFindings = computed(() => partitionDiagnosticsByGroup(diagnostics.value?.findings || []))

const defenseFindings = computed(() => partitionedFindings.value.defense)
const offenseFindings = computed(() => partitionedFindings.value.offense)
const equipmentFindings = computed(() => partitionedFindings.value.equipment)

const defenseCritCount = computed(() => defenseFindings.value.filter(f => f.severity === 'critical').length)
const defenseWarnCount = computed(() => defenseFindings.value.filter(f => f.severity === 'warning').length)
const defenseOkCount = computed(() => defenseFindings.value.filter(f => f.severity === 'ok').length)
const visibleDefenseFindings = computed(() =>
  defenseFindings.value.filter(f => showDefenseOk.value || f.severity !== 'ok')
)

const offenseCritCount = computed(() => offenseFindings.value.filter(f => f.severity === 'critical').length)
const offenseWarnCount = computed(() => offenseFindings.value.filter(f => f.severity === 'warning').length)

const equipmentCritCount = computed(() => equipmentFindings.value.filter(f => f.severity === 'critical').length)
const equipmentWarnCount = computed(() => equipmentFindings.value.filter(f => f.severity === 'warning').length)
const hasAttributeDeficit = computed(() =>
  equipmentFindings.value.some(f => f.category === 'attributes' && f.severity === 'critical')
)

const overviewGroups = computed(() =>
  groupRecommendations(
    filterAwakenedGemCards(filterPassiveCardsForLevel(report.value?.overview || [], characterLevel.value)),
    { sortMode: store.sortMode }
  )
)
const defenseUpgradeGroups = computed(() =>
  overviewGroups.value.filter(g => {
    const ehp = Number(g.primary?.delta?.ehpPct) || 0
    const dps = Number(g.primary?.delta?.dpsPct) || 0
    return ehp >= 2 && ehp > dps * 1.2
  }).slice(0, 6)
)

const slotWeights = computed(() => report.value?.localOptimizations?.slotWeights || [])
const jewelSlotWeights = computed(() => report.value?.localOptimizations?.jewelSlotWeights || [])
const watchersEye = computed(() => report.value?.localOptimizations?.watchersEye || null)
const watchersEyeResults = computed(() => report.value?.watchersEyeResultsByCombo || {})
const activeWatchersEyeMode = computed(() => {
  const we = watchersEye.value
  if (!we) return 'single'
  if (watchersEyeTab.value === 'double' && we.doubleMods?.length) return 'double'
  return 'single'
})
const visibleWatchersEyeCombos = computed(() => {
  const we = watchersEye.value
  if (!we) return []
  return activeWatchersEyeMode.value === 'double' ? (we.doubleMods || []) : (we.singleMods || [])
})
const selfCraftBySlot = computed(() => {
  const explicit = report.value?.localOptimizations?.selfCraftBySlot
  if (explicit && typeof explicit === 'object' && Object.keys(explicit).length > 0) {
    return explicit
  }
  const map = {}
  for (const item of report.value?.localOptimizations?.selfCrafts || []) {
    if (item?.slotName && item.passed !== false && !map[item.slotName]) {
      map[item.slotName] = item
    }
  }
  return map
})
const gemGroups = computed(() =>
  groupRecommendations(filterAwakenedGemCards(report.value?.localOptimizations?.gems || []), { sortMode: store.sortMode })
)
const currentAnoint = computed(() => report.value?.localOptimizations?.anoints?.currentAnoint || '')
const anointGroup = computed(() =>
  groupRecommendations(report.value?.localOptimizations?.anoints?.items || [], { sortMode: store.sortMode })[0] || null
)
const passiveGroups = computed(() =>
  groupRecommendations(
    filterPassiveCardsForLevel(report.value?.localOptimizations?.passives?.items || [], characterLevel.value),
    { sortMode: store.sortMode }
  )
)
const passiveTreeMap = computed(() => report.value?.localOptimizations?.passives?.treeMap || null)
const referenceDiff = computed(() => {
  const ref = report.value?.referenceDiff || null
  if (!ref) return null
  return {
    ...ref,
    items: filterAwakenedGemCards(ref.items || [])
  }
})

const referenceRoadmapSteps = computed(() => {
  const ref = referenceDiff.value
  if (!ref) return []
  const rawSteps = Array.isArray(ref.roadmap?.steps) && ref.roadmap.steps.length
    ? ref.roadmap.steps
    : (() => {
        const quickWins = []
        const soloUpgrades = []
        const bundleAndSystem = []
        for (const card of ref.items || []) {
          if (card.roadmapStep === 'quick_wins') {
            quickWins.push(card)
          } else if (card.roadmapStep === 'solo_upgrades') {
            soloUpgrades.push(card)
          } else if (card.roadmapStep === 'bundle_and_system') {
            bundleAndSystem.push(card)
          } else if (!card.patch || card.subType === 'passiveDiff' || card.isCluster || !card.passed) {
            bundleAndSystem.push(card)
          } else if (card.subType === 'supportSet' || card.subType === 'gem' || (card.subType === 'flask' && !card.isUnique) || card.subType === 'anoint') {
            quickWins.push(card)
          } else {
            soloUpgrades.push(card)
          }
        }
        return [
          {
            stepKey: 'quick_wins',
            stepNumber: 1,
            title: '第一步：零 / 低成本立即可抄',
            subtitle: '主技能辅助连法、宝石等级/品质、低成本圣油涂油与常规功能药剂调整',
            items: quickWins
          },
          {
            stepKey: 'solo_upgrades',
            stepNumber: 2,
            title: '第二步：主力单件独立推进',
            subtitle: '每件均可单独更换不崩抗性/属性（含已通过庄园/工艺台微调自救的参考稀有装）',
            items: soloUpgrades
          },
          {
            stepKey: 'bundle_and_system',
            stepNumber: 3,
            title: '第三步：需捆绑联动 / 体系切换',
            subtitle: '已探测配平的捆绑换装组合、仍需补齐缺口的核心大件，以及星团珠宝/基石天赋差异',
            items: bundleAndSystem
          }
        ]
      })()

  return rawSteps.map(step => {
    const cleanItems = filterAwakenedGemCards(step.items || [])
    const sorted = step.stepKey === 'solo_upgrades'
      ? [...cleanItems].sort((a, b) => compareCardsBySortMode(a, b, store.sortMode))
      : (step.stepKey === 'quick_wins'
          ? [...cleanItems].sort((a, b) => compareCardsBySortMode(a, b, store.sortMode))
          : cleanItems)
    return {
      ...step,
      items: sorted
    }
  })
})

const referenceRoadmapCounts = computed(() => {
  if (!referenceDiff.value) return null
  if (referenceDiff.value.roadmap?.counts) return referenceDiff.value.roadmap.counts
  const steps = referenceRoadmapSteps.value
  const q = steps.find(s => s.stepKey === 'quick_wins')?.items || []
  const s = steps.find(s => s.stepKey === 'solo_upgrades')?.items || []
  const b = steps.find(s => s.stepKey === 'bundle_and_system')?.items || []
  return {
    quickWins: q.length,
    soloUpgrades: s.length,
    bundleAndSystem: b.length,
    craftRescued: s.filter(c => c.craftRescued).length,
    bundleResolved: b.filter(c => c.bundleSwap?.passed).length
  }
})
const tradeResults = computed(() =>
  projectTradeResultsForSortMode(report.value?.tradeResultsBySlot || {}, store.sortMode)
)
const scannedSlotCount = computed(() =>
  Object.values(tradeResults.value || {}).filter(r => r && !r.staleForSortMode).length
)

const offenseUpgradeCount = computed(() =>
  (anointGroup.value ? 1 : 0) + gemGroups.value.length + passiveGroups.value.length
)
const bestOffenseDpsPct = computed(() => {
  const candidates = [
    ...(anointGroup.value ? [anointGroup.value.primary] : []),
    ...gemGroups.value.map(g => g.primary),
    ...passiveGroups.value.map(g => g.primary)
  ]
  return candidates.reduce((max, c) => Math.max(max, Number(c?.delta?.dpsPct) || 0), 0)
})

const allGroupsOpen = computed(() => openGroups.defense && openGroups.offense && openGroups.equipment)

const resistanceMatrixRows = computed(() => {
  const els = resistanceProfile.value?.elements
  if (els) {
    return ['fire', 'cold', 'lightning', 'chaos'].map(key => {
      const e = els[key]
      const isCi = key === 'chaos' && (resistanceProfile.value?.flags?.chaosInoculation || metrics.value.chaosInoculation)
      const valueDisplay = isCi
        ? '免疫'
        : (e.exempt ? `${Math.round(e.value)}%` : `${Math.round(e.value)}% / ${Math.round(e.max)}%`)
      const metaLines = []
      if (e.exempt) {
        if (e.hitShiftOutPct > 0 || e.dotShiftOutPct > 0) {
          metaLines.push(`击中转出 ${e.hitShiftOutPct}% · 持续转出 ${e.dotShiftOutPct}%`)
        }
        metaLines.push(e.exemptionReason || e.noteText)
      } else {
        if (key !== 'chaos' || e.overCap > 0) {
          metaLines.push(`溢出 +${Math.round(e.overCap)}%`)
        }
        if (e.hitShiftOutPct > 0) {
          metaLines.push(`击中已转出 ${e.hitShiftOutPct}%（${e.hitShiftText}）`)
        }
        if (e.noteText) metaLines.push(e.noteText)
      }
      return {
        key,
        nameZh: e.nameZh,
        status: e.status,
        chipClass: e.status === 'exempt' ? 'info' : e.status,
        badgeText: e.badgeText || (e.status === 'ok' ? '已达标' : ''),
        valueDisplay,
        metaLines: metaLines.filter(Boolean)
      }
    })
  }
  const m = metrics.value
  return [
    { key: 'fire', nameZh: '火焰抗性', status: m.fireRes < (m.fireResMax || 75) ? 'danger' : 'ok', chipClass: m.fireRes < (m.fireResMax || 75) ? 'danger' : 'ok', badgeText: m.fireRes < (m.fireResMax || 75) ? '未满' : '已达标', valueDisplay: `${Math.round(m.fireRes || 0)}% / ${Math.round(m.fireResMax || 75)}%`, metaLines: [`溢出 +${Math.round(m.fireResOverCap || 0)}%`] },
    { key: 'cold', nameZh: '冰霜抗性', status: m.coldRes < (m.coldResMax || 75) ? 'danger' : 'ok', chipClass: m.coldRes < (m.coldResMax || 75) ? 'danger' : 'ok', badgeText: m.coldRes < (m.coldResMax || 75) ? '未满' : '已达标', valueDisplay: `${Math.round(m.coldRes || 0)}% / ${Math.round(m.coldResMax || 75)}%`, metaLines: [`溢出 +${Math.round(m.coldResOverCap || 0)}%`] },
    { key: 'lightning', nameZh: '闪电抗性', status: m.lightningRes < (m.lightningResMax || 75) ? 'danger' : 'ok', chipClass: m.lightningRes < (m.lightningResMax || 75) ? 'danger' : 'ok', badgeText: m.lightningRes < (m.lightningResMax || 75) ? '未满' : '已达标', valueDisplay: `${Math.round(m.lightningRes || 0)}% / ${Math.round(m.lightningResMax || 75)}%`, metaLines: [`溢出 +${Math.round(m.lightningResOverCap || 0)}%`] },
    { key: 'chaos', nameZh: '混沌抗性', status: m.chaosInoculation ? 'exempt' : (m.chaosRes < 0 ? 'danger' : 'ok'), chipClass: m.chaosInoculation ? 'info' : (m.chaosRes < 0 ? 'danger' : 'ok'), badgeText: m.chaosInoculation ? 'CI 豁免' : (m.chaosRes < 0 ? '负混抗' : '达标'), valueDisplay: m.chaosInoculation ? '免疫' : `${Math.round(m.chaosRes || 0)}% / ${Math.round(m.chaosResMax || 75)}%`, metaLines: [m.chaosInoculation ? '异灵之体（CI）已生效' : `混沌抗性 ${Math.round(m.chaosRes || 0)}%`] }
  ]
})

function toggleSection(name) {
  openGroups[name] = !openGroups[name]
}

function toggleAllGroups() {
  const next = !allGroupsOpen.value
  openGroups.defense = next
  openGroups.offense = next
  openGroups.equipment = next
}

function criticalActionLabel(item) {
  if (item?.actionType === 'auraConfig') return '调整光环'
  if (item?.actionType === 'mercenaryConfig') return '配置佣兵'
  const target = item?.actionTargetGroup || 'defense'
  if (target === 'offense') return '查看输出明细'
  if (target === 'equipment') return '查看装备明细'
  return '查看防御明细'
}

function handleCriticalAction(item) {
  if (item.actionType === 'auraConfig' || item.actionType === 'mercenaryConfig') {
    store.auraConfigOpen = true
    return
  }
  const target = item.actionTargetGroup || 'defense'
  openGroups[target] = true
  nextTick(() => {
    const refMap = {
      defense: defenseGroupRef.value,
      offense: offenseGroupRef.value,
      equipment: equipmentGroupRef.value
    }
    refMap[target]?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  })
}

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

function groupOptions(group) {
  if (!group?.primary) return []
  return [group.primary, ...(Array.isArray(group.alternatives) ? group.alternatives : [])].filter(Boolean)
}

function resolveGroupActiveCard(group) {
  if (!group) return null
  if (!group.isLevelUpGroup) return group.primary
  return resolveActiveLevelUpCard(groupOptions(group), store.activeLevelUpOptionId) || group.primary
}

function optionPointCost(card) {
  return Math.max(1, Number(card?.pointCost) || card?.patch?.addNodeIds?.length || 1)
}

function onSelectLevelUpOption(opt, options = []) {
  store.selectLevelUpOption(opt, options)
}

function selfCraftForSlot(slotName) {
  return selfCraftBySlot.value?.[slotName] || null
}

function selfCraftStepsText(card) {
  if (!card) return ''
  if (Array.isArray(card.craftingSteps) && card.craftingSteps.length) {
    return card.craftingSteps.map(s => s.label).join(' + ')
  }
  return card.subtitle || card.title || ''
}

function cardCostLabel(card) {
  if (!card) return ''
  return card.costDisplayText || card.costEstimate?.displayText || card.priceText || ''
}

function resolveRoiInfo(card, fallbackDcRate = null) {
  if (!card) return null
  return resolveCardRoiDisplay(card, {
    dcRate: fallbackDcRate || card.dcRate || card.costEstimate?.dcRate || card.craftCost?.dcRate || undefined,
    objective: store.preferences?.objective || report.value?.preferences?.objective || 'balanced'
  })
}

function resolveSwapHealth(card) {
  return formatSwapHealthDisplay(card)
}

function resolveMinionDelta(card) {
  return formatMinionDeltaBadge(card)
}

function formatValuePerDivine(card, fallbackDcRate = null) {
  return resolveRoiInfo(card, fallbackDcRate)?.shortText || ''
}

function craftStepTypeClass(step) {
  const type = String(step?.type || '').toLowerCase()
  if (type === 'eldritch') return 'craft-step-chip--eldritch'
  if (type === 'harvest') return 'craft-step-chip--harvest'
  if (type === 'bench') return 'craft-step-chip--bench'
  return ''
}

function craftStepTooltip(step) {
  const type = String(step?.type || '').toLowerCase()
  if (type === 'eldritch') return '买回后需手动使用古灵余烬/溶液重洗基底隐式词缀'
  if (type === 'harvest') return '买回后需手动前往庄园工艺台转换元素抗性'
  if (type === 'bench') return '买回后需手动在藏身处工艺台附魔（若已有工艺词缀需先洗除）'
  return '买回装备后需手动执行的改造步骤'
}

function isCraftedModLine(modText) {
  return /^\s*\[工艺\]/.test(String(modText || ''))
}

function modChipClass(modText) {
  return isCraftedModLine(modText) ? 'mod-chip--crafted' : ''
}

function visibleTradeCards(slotName) {
  const slotResult = tradeResults.value?.[slotName]
  const resolved = resolveTradeSlotResultForSortMode(slotResult, store.sortMode)
  if (!resolved.valid) return []
  const list = hasCompleteSortModeVariants(slotResult)
    ? resolved.recommended
    : [...resolved.recommended].sort((a, b) => compareCardsBySortMode(a, b, store.sortMode))
  return isExpanded(`trade:${slotName}`) ? list.slice(0, 6) : list.slice(0, 1)
}

function visibleWatchersEyeLiveCards(comboId) {
  const raw = watchersEyeResults.value?.[comboId]?.recommended || []
  const list = [...raw].sort((a, b) => compareCardsBySortMode(a, b, store.sortMode))
  return isExpanded(`welive:${comboId}`) ? list.slice(0, 6) : list.slice(0, 2)
}

function toWatchersEyeBundleCard(combo) {
  return {
    id: combo.comboId,
    title: `守望之眼：${(combo.modLinesZh || [combo.textZh]).join(' ＋ ')}`,
    category: 'trade',
    subType: 'watchersEye',
    priceText: '',
    patch: combo.patch
  }
}

function jewelSlotDisplayLabel(slot) {
  if (!slot) return '珠宝孔'
  if (slot.jewelCategory === 'abyss') {
    const baseLabel = slotLabel(slot.slotName)
    return slot.parentItemNameZh ? `${slot.parentItemNameZh} · ${baseLabel.replace(/^.+? · /, '')}` : baseLabel
  }
  if (slot.isClusterSubSocket) {
    return `星团子珠宝孔 #${slot.nodeId || ''}`
  }
  return slotLabel(slot.slotName)
}

function resolveSlotGap(slot) {
  return slot?.slotGap || tradeResults.value?.[slot?.slotName]?.slotGap || null
}

function slotGapItems(slot) {
  const gap = resolveSlotGap(slot)
  if (!gap || typeof gap !== 'object') return []
  const items = []
  const exemptSet = new Set(resistanceProfile.value?.exemptElementalKeys || [])
  const fireGap = exemptSet.has('fire') ? 0 : Math.max(0, Number(gap.fireResGap) || 0)
  const coldGap = exemptSet.has('cold') ? 0 : Math.max(0, Number(gap.coldResGap) || 0)
  const lightGap = exemptSet.has('lightning') ? 0 : Math.max(0, Number(gap.lightningResGap) || 0)
  const totalEle = exemptSet.size > 0
    ? (fireGap + coldGap + lightGap)
    : (Number(gap.totalEleResGap) > 0 ? Number(gap.totalEleResGap) : (fireGap + coldGap + lightGap))

  if (totalEle >= 1) items.push(`元素总抗 ${Math.round(totalEle)}%`)
  if (!resistanceProfile.value?.exemptChaos && Number(gap.chaosResGap) >= 1) items.push(`混沌抗 ${Math.round(gap.chaosResGap)}%`)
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

function passiveSubTypeLabel(card) {
  const st = card?.subType
  if (st === 'mastery') return '专精 · 0点'
  if (st === 'branchSwap') {
    const freed = Number(card?.pointsFreed) || (card?.patch?.removeNodeIds?.length || 2)
    return `重组 · 退${freed}点`
  }
  if (st === 'swap') return '1换1改点'
  if (st === 'multiNext') {
    const cost = Number(card?.pointCost) || (card?.patch?.addNodeIds?.length || 2)
    return `多步 · ${cost}点`
  }
  return '升级加点'
}

function referenceSubTypeLabel(card) {
  const st = card?.subType
  if (st === 'slot') return '装备借装'
  if (st === 'flask') return '药剂抄作业'
  if (st === 'jewel') return card?.isCluster ? '星团珠宝' : (card?.isTimeless ? '永恒珠宝' : '珠宝抄作业')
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

function categoryLabel(cat) {
  const map = { gem: '宝石', anoint: '涂油', passive: '天赋', reference: '抄作业', trade: '市集装备', selfCraft: '低成本自改' }
  return map[cat] || cat
}

function gemTagLabel(subType) {
  if (subType === 'replaceSupport') return '辅助替换'
  return '等级/品质'
}

function retainedListForSlot(slot) {
  return store.getEffectiveRetainedMods(slot)
}

function isModRetained(slot, modKey) {
  return retainedListForSlot(slot).some(item => item.modKey === modKey)
}

function getRetainedMin(slot, modKey) {
  const found = retainedListForSlot(slot).find(item => item.modKey === modKey)
  return found && found.min != null && found.min !== '' ? Number(found.min) : undefined
}

function onRetainedMinInput(slot, modKey, value) {
  const raw = value && typeof value === 'object' ? (value.target?.value ?? '') : (value ?? '')
  store.setRetainedModMin(slot, modKey, raw)
}

function hasRecommendedRetain(slot) {
  return (slot?.currentMods || []).some(m => m.queryable && m.recommendedRetain)
}

function sortedCurrentMods(slot) {
  const list = [...(slot?.currentMods || [])]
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
  if (!result || result.staleForSortMode) return false
  const currentSig = serializeRetainedSignature(retainedListForSlot(slot))
  const lastSig = serializeRetainedSignature(result.retainedMods || [])
  return currentSig !== lastSig
}

function fmtPct(val) {
  const n = Number(val) || 0
  return `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`
}

function resolveDisplayEhpPct(delta) {
  if (!delta) return 0
  if (delta.ehpAsymptotic && Number.isFinite(Number(delta.effectiveEhpPct))) {
    return Number(delta.effectiveEhpPct)
  }
  return Number(delta.ehpPct) || 0
}

function hasSignificantWatchersEyeDelta(delta) {
  if (!delta) return false
  if (Math.abs(Number(delta.dpsPct) || 0) >= 0.05) return true
  if (Math.abs(resolveDisplayEhpPct(delta)) >= 0.05) return true
  if (delta.ehpAsymptotic) {
    if (Math.abs(Number(delta.physMaxHitPct) || 0) >= 0.05) return true
    if (Math.abs(Number(delta.eleMaxHitPct) || 0) >= 0.05) return true
  }
  return false
}

function formatAsymptoticEhpTooltip(delta) {
  if (!delta) return ''
  return `当前构筑含高格挡/受击回复，PoB 原始 EHP（${fmtPct(delta.ehpPct)}）处于近无穷奇点放大区间；已按一击线锚定评估（物理一击 ${fmtPct(delta.physMaxHitPct)} / 元素一击 ${fmtPct(delta.eleMaxHitPct)}）`
}

function formatWatchersEyeBaselineTooltip(cur) {
  if (!cur) return ''
  const parts = [`当前已装备守望之眼（${cur.slotLabel || '三相孔'}）：${(cur.modsZh || []).join('；')}`]
  if (cur.fixedModsZh?.length) {
    parts.push(`固定词缀：${cur.fixedModsZh.join('、')}`)
  }
  if (cur.implicitsZh?.length) {
    parts.push(`基底词缀（本地对照已沿用）：${cur.implicitsZh.join('；')}`)
  }
  parts.push('本地排行按中位值（5% 生命/护盾/魔力 + 光环词缀中位 Roll）对照；若已装备高 Roll 同词缀可能略呈负值，可点击「试算在售」按市集真实 Roll 实算')
  return parts.join(' ｜ ')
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

function referenceStepEmptyText(stepKey) {
  if (stepKey === 'quick_wins') return '当前技能连法、宝石等级/品质、低成本涂油与普通药剂与参考构筑已基本一致。'
  if (stepKey === 'solo_upgrades') return '暂无可直接单件独立推进的参考装备或珠宝。'
  return '暂无需要捆绑联动换装或基石/星团体系切换的差异项。'
}

function referenceTradeTooltip(card) {
  const spec = card?.tradeSearch
  if (!spec) return ''
  if (spec.kind === 'unique') {
    return spec.summaryZh || '按当前区服精确暗金名称一键直达官方市集搜索页'
  }
  const modPreview = Array.isArray(spec.matchedMods) && spec.matchedMods.length
    ? `：${spec.matchedMods.slice(0, 4).map(m => m.textZh).join(' / ')}`
    : ''
  return `${spec.summaryZh || '提取核心词缀并按 82% 折算下限构造平替搜索'}${modPreview}`
}

async function handleOpenReferenceTrade(card) {
  if (!card?.tradeSearch?.queryable || openingRefTradeId.value) return
  openingRefTradeId.value = card.id
  try {
    const ok = await store.openReferenceTrade(card)
    if (!ok) {
      ElMessage.warning('未能构造该装备的官方市集搜索链接')
    }
  } catch (err) {
    ElMessage.error(err?.message || '打开官方市集搜索失败')
  } finally {
    openingRefTradeId.value = ''
  }
}

async function openTrade(url) {
  if (!url) return
  await electronApi.pobAdvisor.openTradeUrl(url)
}
</script>

<style scoped lang="less">
.advisor-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* 第二层：最关键 3 条建议 */
.top3-section {
  border-radius: 10px;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
  padding: 16px 20px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.section-header-left {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.sort-mode-switch,
.trade-sort-switch {
  flex-shrink: 0;
}
.roi-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 4px;
  font-family: var(--font-numeric, monospace);
  font-size: 11px;
  font-weight: 600;
  color: var(--success-color);
  border: 1px solid color-mix(in srgb, var(--success-color) 32%, transparent);
  background: color-mix(in srgb, var(--success-color) 10%, transparent);
  white-space: nowrap;
}
.roi-badge--hot {
  color: var(--success-color);
  font-weight: 700;
  border-color: color-mix(in srgb, var(--success-color) 52%, transparent);
  background: color-mix(in srgb, var(--success-color) 18%, transparent);
}
.self-craft-compare-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--success-color) 36%, var(--border-base));
  background: color-mix(in srgb, var(--success-color) 7%, var(--surface-1, var(--bg-primary)));
  transition: border-color 0.15s ease;
  &.selected {
    border-color: var(--brand-color);
  }
}
.self-craft-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.self-craft-tag {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
  color: var(--success-color);
  background: color-mix(in srgb, var(--success-color) 15%, transparent);
  white-space: nowrap;
  flex-shrink: 0;
}
.self-craft-text {
  font-size: 12px;
  color: var(--text-primary);
  line-height: 1.4;
  min-width: 0;
}
.self-craft-main strong {
  color: var(--warning-color);
  font-weight: 600;
}
.self-craft-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.section-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}
.section-title-icon {
  color: var(--brand-color);
  font-size: 16px;
}
.section-sub {
  font-size: 12px;
  color: var(--text-secondary);
}

.top3-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.action-card-shell {
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  overflow: hidden;
  transition: border-color 0.15s ease, background-color 0.15s ease;
  &:hover {
    border-color: var(--control-hover-border, var(--border-base));
  }
  &.is-critical {
    border-color: color-mix(in srgb, var(--danger-color) 42%, transparent);
    background: linear-gradient(90deg, color-mix(in srgb, var(--danger-color) 11%, transparent) 0%, var(--surface-2, var(--bg-secondary)) 45%);
  }
  &.is-selected,
  &.is-expanded {
    border-color: color-mix(in srgb, var(--brand-color) 55%, var(--border-base));
  }
  &.is-selected {
    border-color: var(--brand-color);
  }
}
.action-card-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 13px 15px;
}
.action-left {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
  flex: 1;
}
.action-checkbox {
  margin-top: 2px;
  flex-shrink: 0;
}
.action-checkbox-spacer {
  width: 14px;
  flex-shrink: 0;
}
.rank-badge {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-numeric, monospace);
  font-size: 12.5px;
  font-weight: 700;
  flex-shrink: 0;
  margin-top: 1px;
  background: color-mix(in srgb, var(--brand-color) 13%, transparent);
  border: 1px solid color-mix(in srgb, var(--brand-color) 38%, transparent);
  color: var(--brand-color);
}
.action-card-shell.is-critical .rank-badge {
  background: color-mix(in srgb, var(--danger-color) 14%, transparent);
  border-color: color-mix(in srgb, var(--danger-color) 42%, transparent);
  color: var(--danger-color);
}
.action-body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.action-meta-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.action-cat {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
}
.action-card-shell.is-critical .action-cat {
  color: var(--danger-color);
}
.action-cost {
  font-size: 11.5px;
  color: var(--warning-color);
  padding: 0 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--warning-color) 13%, transparent);
  white-space: nowrap;
}
.levelup-count-pill {
  font-size: 11px;
  font-weight: 600;
  color: var(--brand-color);
  padding: 1px 7px;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--brand-color) 36%, transparent);
  background: color-mix(in srgb, var(--brand-color) 12%, transparent);
  white-space: nowrap;
}
.levelup-toggle-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--brand-color);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.15s ease;
  &:hover {
    background: color-mix(in srgb, var(--brand-color) 12%, transparent);
  }
}
.alt-inline-toggle {
  align-self: flex-start;
  margin-top: 2px;
  padding-left: 2px;
}
.levelup-chevron {
  font-size: 12px;
  transition: transform 0.18s ease;
  &.open {
    transform: rotate(180deg);
  }
}
.levelup-drawer {
  border-top: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
  padding: 10px 15px 12px 58px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.levelup-drawer-head {
  font-size: 11.5px;
  color: var(--text-secondary);
}
.levelup-option-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.levelup-option-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  transition: border-color 0.15s ease, background-color 0.15s ease;
  &.active {
    border-color: color-mix(in srgb, var(--brand-color) 52%, transparent);
    background: color-mix(in srgb, var(--brand-color) 8%, var(--surface-2, var(--bg-secondary)));
  }
}
.levelup-option-row--alt {
  background: var(--surface-1, var(--bg-primary));
}
.levelup-option-left {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.levelup-opt-index {
  width: 20px;
  height: 20px;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-numeric, monospace);
  font-size: 11px;
  font-weight: 700;
  color: var(--text-secondary);
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);
  flex-shrink: 0;
  margin-top: 1px;
}
.levelup-option-row.active .levelup-opt-index {
  color: var(--brand-color);
  border-color: color-mix(in srgb, var(--brand-color) 42%, transparent);
  background: color-mix(in srgb, var(--brand-color) 14%, transparent);
}
.levelup-option-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.levelup-option-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.levelup-option-sub {
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.4;
}
.levelup-option-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.levelup-active-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--brand-color);
  border: 1px solid color-mix(in srgb, var(--brand-color) 40%, transparent);
  background: color-mix(in srgb, var(--brand-color) 13%, transparent);
  white-space: nowrap;
}
.action-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}
.action-desc {
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.45;
}
.action-warn {
  font-size: 12px;
  color: var(--warning-color);
}
.action-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}
.delta-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.delta-pill {
  padding: 3px 8px;
  border-radius: 5px;
  font-family: var(--font-numeric, monospace);
  font-size: 12px;
  font-weight: 600;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
  color: var(--text-secondary);
  &.pos {
    color: var(--success-color);
    border-color: color-mix(in srgb, var(--success-color) 36%, transparent);
    background: color-mix(in srgb, var(--success-color) 12%, transparent);
  }
  &.neg, &.danger {
    color: var(--danger-color);
    border-color: color-mix(in srgb, var(--danger-color) 40%, transparent);
    background: color-mix(in srgb, var(--danger-color) 12%, transparent);
  }
}

/* 第三层：防御 / 输出 / 装备 折叠手风琴 */
.groups-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 2px;
}
.groups-header-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

.accordion-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border: 0;
}
.group-panel {
  border-radius: 10px;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
  overflow: hidden;
  transition: border-color 0.15s ease;
  &.open {
    border-color: var(--control-hover-border, var(--border-base));
  }
  :deep(.el-collapse-item__header) {
    height: auto;
    min-height: 58px;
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
.group-trigger {
  width: 100%;
  flex: 1;
  min-width: 0;
  padding: 14px 10px 14px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  text-align: left;
}
.group-trigger-left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.group-icon-box {
  width: 34px;
  height: 34px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--surface-2, var(--bg-secondary));
  border: 1px solid var(--border-base);
  color: var(--brand-color);
  flex-shrink: 0;
  font-size: 17px;
}
.linear-svg {
  width: 17px;
  height: 17px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.65;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.group-title-col {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.group-name {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--text-primary);
}
.group-summary-text {
  font-size: 12.5px;
  color: var(--text-secondary);
}
.group-trigger-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}
.summary-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.summary-chip {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 500;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-regular);
  white-space: nowrap;
  &.ok {
    border-color: color-mix(in srgb, var(--success-color) 36%, transparent);
    background: color-mix(in srgb, var(--success-color) 13%, transparent);
    color: var(--success-color);
  }
  &.warn {
    border-color: color-mix(in srgb, var(--warning-color) 38%, transparent);
    background: color-mix(in srgb, var(--warning-color) 13%, transparent);
    color: var(--warning-color);
  }
  &.danger {
    border-color: color-mix(in srgb, var(--danger-color) 42%, transparent);
    background: color-mix(in srgb, var(--danger-color) 13%, transparent);
    color: var(--danger-color);
  }
  &.info {
    border-color: color-mix(in srgb, var(--info-color, #709CC6) 38%, transparent);
    background: color-mix(in srgb, var(--info-color, #709CC6) 13%, transparent);
    color: var(--info-color, #709CC6);
  }
}
.chevron-icon {
  color: var(--text-secondary);
  transition: transform 0.18s ease;
}
.group-panel.open .chevron-icon {
  transform: rotate(180deg);
  color: var(--text-primary);
}

.group-body {
  padding: 16px 18px 18px;
  border-top: 1px solid var(--border-lighter, var(--border-base));
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.sub-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sub-block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.sub-block-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

/* 四抗与承伤转换 4 列明细卡 */
.res-matrix {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.res-detail-card {
  padding: 11px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  display: flex;
  flex-direction: column;
  gap: 6px;
  &.exempt {
    border-color: color-mix(in srgb, var(--info-color, #709CC6) 32%, transparent);
    background: linear-gradient(180deg, color-mix(in srgb, var(--info-color, #709CC6) 9%, transparent) 0%, var(--surface-2, var(--bg-secondary)) 100%);
  }
  &.danger {
    border-color: color-mix(in srgb, var(--danger-color) 42%, transparent);
    background: linear-gradient(180deg, color-mix(in srgb, var(--danger-color) 10%, transparent) 0%, var(--surface-2, var(--bg-secondary)) 100%);
  }
  &.warn {
    border-color: color-mix(in srgb, var(--warning-color) 38%, transparent);
  }
}
.rd-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.rd-name { font-size: 12px; color: var(--text-regular); }
.rd-val {
  font-family: var(--font-numeric, monospace);
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
}
.rd-meta {
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.45;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

/* 体检条目行 */
.diag-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.diag-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  &.sev-critical { border-color: color-mix(in srgb, var(--danger-color) 42%, transparent); }
  &.sev-warning { border-color: color-mix(in srgb, var(--warning-color) 40%, transparent); }
}
.diag-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-top: 6px;
  flex-shrink: 0;
}
.sev-critical .diag-dot { background: var(--danger-color); }
.sev-warning .diag-dot { background: var(--warning-color); }
.sev-ok .diag-dot { background: var(--success-color); }
.sev-info .diag-dot { background: var(--info-color, #709CC6); }
.diag-content {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  font-size: 12.5px;
  strong { color: var(--text-primary); font-size: 13px; }
  .detail { color: var(--text-secondary); }
  .tip { color: var(--brand-color); font-size: 12px; }
}

/* 紧凑升级卡片 */
.card-list, .group-shell { display: flex; flex-direction: column; gap: 8px; }
.compact-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  &.selected { border-color: var(--brand-color); }
  &.intercepted { opacity: 0.86; border-style: dashed; }
  &.tradeoff-card { border-color: color-mix(in srgb, var(--warning-color) 52%, transparent); }
}
.compact-card-left {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
  flex: 1;
}
.compact-card-body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
}
.compact-card-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.compact-card-sub {
  font-size: 12px;
  color: var(--text-secondary);
}
.compact-card-right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-shrink: 0;
  flex-wrap: wrap;
  max-width: 52%;
}
.alt-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-left: 16px;
  border-left: 2px solid var(--border-base);
  margin-left: 8px;
}
.alt-card {
  background: var(--surface-1, var(--bg-primary));
}
.alt-btn {
  align-self: flex-start;
  margin-top: 2px;
}

.empty-tip, .empty-mini {
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-secondary);
  font-size: 12.5px;
}
.warn-line { font-size: 12px; color: var(--warning-color); }
.warn-tradeoff {
  padding: 5px 8px;
  border-radius: 5px;
  border: 1px solid color-mix(in srgb, var(--warning-color) 42%, transparent);
  background: color-mix(in srgb, var(--warning-color) 10%, transparent);
  color: var(--warning-color);
  font-size: 12px;
}
.violation-line { font-size: 12px; color: var(--danger-color); }
.repair-line { font-size: 12px; color: var(--success-color); }

/* 装备组：市集工作台 */
.trade-toolbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--surface-2, var(--bg-secondary));
  border: 1px solid var(--border-base);
}
.trade-toolbar-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.trade-budget-control { display: inline-flex; align-items: center; gap: 6px; }
.trade-budget-label { font-size: 12px; color: var(--text-secondary); }
.trade-budget-input { width: 106px; }
.trade-toolbar-status {
  display: flex;
  align-items: center;
  width: 100%;
  min-width: 0;
  height: 20px;
}
.scan-status {
  display: block;
  width: 100%;
  min-width: 0;
  font-size: 12px;
  line-height: 20px;
  color: var(--brand-color);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.slot-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.slot-card {
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  &.slot-card--wide {
    grid-column: 1 / -1;
  }
}
.slot-card-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.slot-info {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  font-size: 13px;
}
.slot-item-name { color: var(--text-secondary); font-size: 12px; }
.slot-meta-line {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-secondary);
}
.gap-ok { color: var(--success-color); }
.gap-warn { color: var(--warning-color); }
.slot-potential { color: var(--text-secondary); }

.slot-config-box {
  padding-top: 8px;
  border-top: 1px solid var(--border-base);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.weight-tags { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.weight-caption { font-size: 12px; color: var(--text-secondary); }
.retain-box {
  padding: 9px 11px;
  border-radius: 6px;
  background: var(--surface-1, var(--bg-primary));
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
.retain-header-left, .retain-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.retain-caption { font-size: 12px; color: var(--text-secondary); }
.retain-dirty-tip { font-size: 11.5px; color: var(--warning-color); }
.retain-mod-list { display: flex; flex-wrap: wrap; gap: 6px; }
.retain-mod-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 5px;
  font-size: 12px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;
  &.active {
    border-color: var(--warning-color);
    background: color-mix(in srgb, var(--warning-color) 12%, transparent);
    color: var(--text-primary);
  }
  &.disabled { opacity: 0.45; cursor: not-allowed; }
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
}
.retain-mod-chip.active .retain-check {
  border-color: var(--warning-color);
  background: var(--warning-color);
  color: #111;
}
.retain-source-badge {
  font-size: 10.5px;
  padding: 0 4px;
  border-radius: 3px;
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);
}
.retain-reason-badge {
  font-size: 10.5px;
  padding: 0 4px;
  border-radius: 3px;
  color: var(--warning-color);
  background: color-mix(in srgb, var(--warning-color) 14%, transparent);
}
.retain-min-wrap {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: 2px;
  padding-left: 5px;
  border-left: 1px solid var(--border-base);
}
.retain-min-op { font-size: 11px; color: var(--text-secondary); }
.retain-min-input {
  width: 48px;
  height: 20px;
  padding: 0 4px;
  border-radius: 3px;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
  color: var(--text-primary);
  font-size: 11.5px;
  outline: none;
}

.trade-result-box {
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
.trade-meta-actions { display: flex; align-items: center; gap: 8px; }
.diag-panel {
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-secondary);
}
.diag-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.diag-route-chip, .diag-violation-chip {
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--bg-secondary));
  color: inherit;
  font: inherit;
}
.diag-route-chip--link {
  cursor: pointer;
  color: var(--el-color-primary);
  &:hover {
    border-color: var(--el-color-primary);
    background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
  }
}
.diag-violation-chip { color: var(--danger-color); }
.price-inline {
  font-size: 11.5px;
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--warning-color) 14%, transparent);
  color: var(--warning-color);
  font-weight: 600;
}
.instant-inline {
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--brand-color) 14%, transparent);
  color: var(--brand-color);
}
.craft-steps-row, .item-mods { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 3px; align-items: center; }
.craft-steps-row {
  margin-top: 4px;
  margin-bottom: 1px;
}
.craft-steps-caption {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--pob-craft-accent, #56B6CC);
  white-space: nowrap;
}
.craft-step-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 500;
  padding: 2px 7px;
  border-radius: 4px;
  background: var(--pob-craft-bg, rgba(86, 182, 204, 0.13));
  border: 1px solid var(--pob-craft-border, rgba(86, 182, 204, 0.38));
  color: var(--pob-craft-text, #8AD7E8);
  line-height: 1.35;
}
.craft-step-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--pob-craft-accent, #56B6CC);
  flex-shrink: 0;
}
.craft-step-chip--eldritch .craft-step-dot {
  background: var(--pob-craft-dot-eldritch, #56B6CC);
}
.craft-step-chip--bench .craft-step-dot {
  background: var(--pob-craft-dot-bench, #709CC6);
}
.craft-step-chip--harvest .craft-step-dot {
  background: var(--pob-craft-dot-harvest, #5BB89A);
}
.mod-chip {
  font-size: 11.5px;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-base);
  color: var(--text-secondary);
}
.mod-chip--crafted {
  background: var(--pob-crafted-native-bg, rgba(112, 156, 198, 0.08));
  border-style: dashed;
  border-color: var(--pob-crafted-native-border, rgba(112, 156, 198, 0.34));
  color: var(--pob-crafted-native-text, #84BBD0);
}
.intercepted-title { font-size: 12px; font-weight: 600; color: var(--danger-color); margin-top: 4px; }
.cursor-help { cursor: help; }

/* 守望之眼（三相珠宝）轻量嵌入样式 */
.we-head-left, .we-head-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.we-aura-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--surface-2, var(--bg-secondary));
  border: 1px solid var(--border-base);
}
.we-aura-caption {
  font-size: 12px;
  color: var(--text-secondary);
  margin-right: 2px;
}
.we-rank-index {
  width: 22px;
  height: 22px;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-numeric, monospace);
  font-size: 11.5px;
  font-weight: 700;
  color: var(--brand-color);
  background: color-mix(in srgb, var(--brand-color) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--brand-color) 32%, transparent);
  flex-shrink: 0;
}
.we-mod-lines {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.we-mod-text {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.45;
}
.we-row-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.we-live-result {
  margin-left: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));
}

/* 参考 PoB 三步走抄作业路线 */
.ref-roadmap-head {
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 8px;
}
.ref-head-left {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ref-head-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.ref-roadmap-steps {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.ref-step-block {
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--surface-2, var(--bg-secondary));
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ref-step-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ref-step-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ref-step-num {
  width: 20px;
  height: 20px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--brand-color);
  background: color-mix(in srgb, var(--brand-color) 14%, transparent);
  flex-shrink: 0;
}
.ref-step-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.ref-step-count {
  font-size: 11.5px;
  color: var(--text-secondary);
}
.ref-step-help {
  font-size: 11.5px;
  color: var(--text-secondary);
  text-decoration: underline dotted;
  text-underline-offset: 2px;
}
.ref-step-sort-hint {
  font-size: 11.5px;
  color: var(--text-secondary);
}
.ref-step-empty {
  font-size: 12px;
  color: var(--text-secondary);
  padding: 4px 2px;
}
.ref-roadmap-card {
  background: var(--surface-1, var(--bg-primary));
  &.is-bundle-resolved {
    border-color: color-mix(in srgb, var(--el-color-primary) 42%, var(--border-base));
  }
}
.ref-rescue-row,
.ref-bundle-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 2px;
}
.ref-rescue-text {
  font-size: 12px;
  color: var(--success-color);
  font-weight: 500;
}
.ref-rescue-note {
  font-size: 11.5px;
  color: var(--text-secondary);
  text-decoration: underline dotted;
  text-underline-offset: 2px;
}
.ref-bundle-note {
  font-size: 12px;
  color: var(--el-color-primary);
}
.ref-card-right {
  flex-wrap: wrap;
  justify-content: flex-end;
}

.swap-health-pill {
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
.swap-risk-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 3px;
}
.swap-risk-line {
  font-size: 11.5px;
  line-height: 1.4;
  &.tone-danger { color: var(--danger-color); font-weight: 600; }
  &.tone-warn { color: var(--warning-color); }
  &.tone-ok { color: var(--success-color); }
}

@media (max-width: 1120px) {
  .res-matrix {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 960px) {
  .action-card-main {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }
  .action-right {
    justify-content: space-between;
    padding-left: 66px;
    flex-wrap: wrap;
  }
  .levelup-drawer {
    padding: 10px 14px 12px 14px;
  }
  .levelup-option-row {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }
  .levelup-option-right {
    justify-content: flex-end;
    flex-wrap: wrap;
  }
  .compact-card {
    flex-direction: column;
    align-items: stretch;
  }
  .compact-card-right {
    justify-content: space-between;
    flex-wrap: wrap;
  }
  .group-trigger {
    flex-wrap: wrap;
    gap: 10px;
  }
  .group-trigger-right {
    width: 100%;
    justify-content: space-between;
    padding-left: 46px;
    flex-wrap: wrap;
  }
  .slot-grid {
    grid-template-columns: 1fr;
  }
}
</style>
