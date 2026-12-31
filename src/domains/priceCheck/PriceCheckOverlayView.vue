<template>
  <div
    class="overlay-frame"
    :class="{
      preview: props.previewMode,
      'has-side-wing': props.previewMode && sideWingVisible,
      'wing-left': props.previewMode && sideWingSide === 'left',
      'wing-right': !props.previewMode || sideWingSide !== 'left'
    }"
  >
  <div ref="overlayShellRef" class="overlay-shell" :class="{ preview: props.previewMode, 'game-text-english': state?.model?.presentation?.language === 'en' }" @pointerdown="handleGlobalPointerDown">
    <div class="overlay-bottom-ornament" aria-hidden="true"></div>
    <div class="market-heading">
      <strong>市集查价</strong>
      <button class="close-button" aria-label="关闭" :disabled="props.previewMode" :title="props.previewMode ? '预览模式不会关闭真实浮窗' : '关闭'" @click="close"></button>
    </div>

    <main v-if="state && state.status !== 'idle'" class="content">
      <section v-if="state.status === 'parsing' && !state.model" class="panel parsing-skeleton" aria-live="polite">
        <div class="parsing-header">
          <strong class="parsing-title">{{ state.preview?.title || '正在读取物品…' }}</strong>
          <span v-if="state.preview?.subtitle" class="parsing-subtitle">{{ state.preview.subtitle }}</span>
        </div>
        <div class="parsing-status">
          {{ state.dictionaryWarming ? '正在加载汉化词库并识别物品…' : '正在识别物品与词缀…' }}
        </div>
        <div class="parsing-bars" aria-hidden="true">
          <div class="parsing-bar parsing-bar-lg"></div>
          <div class="parsing-bar parsing-bar-md"></div>
          <div class="parsing-bar parsing-bar-sm"></div>
        </div>
      </section>
      <section
        v-else-if="!state.model && state.status !== 'error' && !state.result"
        class="panel parsing-skeleton"
        aria-live="polite"
      >
        <div class="parsing-header">
          <strong class="parsing-title">{{ state.preview?.title || '正在加载查价内容…' }}</strong>
          <span v-if="state.preview?.subtitle" class="parsing-subtitle">{{ state.preview.subtitle }}</span>
        </div>
        <div class="parsing-status">若未自动刷新，请回到游戏重新按查价快捷键重试。</div>
      </section>

      <section v-if="state.model" class="panel identity">
        <div class="identity-main">
          <div v-if="toggleableIdentityName" class="identity-name-row" :class="habitRowClasses(state.model.identityAutoSelection)" @contextmenu.prevent="canToggleName && openHabitMenu($event, buildIdentityHabitTarget())">
            <button
              type="button"
              class="identity-name filter-row"
              :class="{ enabled: nameFilterEnabled, disabled: !canToggleName }"
              :aria-pressed="nameFilterEnabled"
              :disabled="!canToggleName"
              :title="identityTooltip"
              @click="setNameFilterEnabled(!nameFilterEnabled)"
              @keydown.enter.prevent="setNameFilterEnabled(!nameFilterEnabled)"
              @keydown.space.prevent="setNameFilterEnabled(!nameFilterEnabled)"
            >
              <strong>{{ toggleableIdentityName }}</strong>
              <small v-if="!canToggleName">{{ isBaseTypeIdentityToggle ? '大类不可用，底材名称必须保留' : '大类不可用，名称必须保留' }}</small>
            </button>
            <button
              v-if="canToggleName && habitEditable"
              type="button"
              class="habit-pin-btn identity-pin-btn"
              :class="habitPinButtonClasses(state.model.identityAutoSelection)"
              :title="pinButtonTitle(state.model.identityAutoSelection)"
              :aria-label="isBaseTypeIdentityToggle ? '固定底材名称筛选习惯' : '固定物品名称筛选习惯'"
              @click.stop="cycleHabitPin(buildIdentityHabitTarget())"
              @keydown.enter.stop.prevent="cycleHabitPin(buildIdentityHabitTarget())"
              @keydown.space.stop.prevent="cycleHabitPin(buildIdentityHabitTarget())"
            >
              <span v-if="showLearnedBadge(state.model.identityAutoSelection)" class="habit-learned-badge">习</span>
              <svg class="habit-pin-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M5.5 2.5h5l-.8 3.6 1.8 1.9v1H4.5v-1l1.8-1.9-.8-3.6Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" :fill="isSolidPin(state.model.identityAutoSelection) ? 'currentColor' : 'none'" />
                <path d="M8 9v4.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                <path v-if="isNeverPin(state.model.identityAutoSelection)" d="M3 13L13 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
              </svg>
            </button>
          </div>
          <strong v-else class="identity-static-name">{{ gameText(state.model.identity?.displayName || state.model.item.name || state.model.item.baseType) }}</strong>
          <span class="identity-meta">{{ identityMetaText }}</span>
        </div>
        <div v-if="activeFlags.length || currentItemDust || currentItemSource" class="identity-side">
          <button
            v-if="currentItemSource"
            type="button"
            class="source-pill"
            :class="{ active: sideWingVisible, 'is-subtle': currentItemSource.autoExpandEligible === false }"
            :title="currentItemSource.badgeTooltip"
            :aria-expanded="sideWingVisible"
            @click="toggleSourceWing"
          >
            <span class="source-pill-dot" aria-hidden="true"></span>
            <span class="source-pill-text">{{ currentItemSource.badgeText }}</span>
            <span class="source-pill-arrow" aria-hidden="true">{{ sideWingVisible ? '‹' : '›' }}</span>
          </button>
          <div
            v-if="currentItemDust"
            class="dust-pill"
            :title="currentItemDustTooltip"
            :aria-label="currentItemDustTooltip"
          >
            <img
              class="dust-icon"
              :src="thaumaturgicDustIcon"
              :alt="currentDustLabel"
              :title="currentItemDustTooltip"
              decoding="async"
            >
            <strong class="dust-pill-value">{{ formatDustNumber(currentItemDust.currentDust) }}</strong>
            <small v-if="currentItemDust.q20Dust > currentItemDust.currentDust" class="dust-pill-q20">
              {{ currentDustQ20Prefix }} {{ formatDustNumber(currentItemDust.q20Dust) }}
            </small>
          </div>
          <div v-if="activeFlags.length" class="flags">
            <span v-for="flag in activeFlags" :key="flag">{{ flag }}</span>
          </div>
        </div>
      </section>

      <section v-if="localPriceCard" class="panel local-price-bar" :class="`local-price-bar--${localPriceCard.confidenceLevel}`" aria-live="polite">
        <div class="local-price-main">
          <div class="local-price-values">
            <span class="local-price-kicker">参考价</span>
            <strong class="local-price-unit" :title="localPriceCard.unitTooltip">
              <template v-if="localPriceCard.primaryPrice.hasIcon">
                <span class="local-price-num">{{ localPriceCard.primaryPrice.amountText }}</span>
                <span class="local-price-times" aria-hidden="true">×</span>
                <img
                  class="listing-currency-icon local-price-icon"
                  :src="localPriceCard.primaryPrice.iconSrc"
                  :alt="localPriceCard.primaryPrice.currencyName"
                  decoding="async"
                  @error="handleCurrencyIconError(localPriceCard.primaryPrice.iconSrc)"
                >
              </template>
              <template v-else>{{ localPriceCard.primaryPrice.fallbackText }}</template>
            </strong>
            <span v-if="localPriceCard.secondaryText" class="local-price-secondary">{{ localPriceCard.secondaryText }}</span>
            <span v-if="localPriceCard.stackTotalText" class="local-price-stack" :title="localPriceCard.stackTooltip">
              {{ localPriceCard.stackTotalText }}
            </span>
            <span
              v-if="localPriceCard.change7dText"
              class="local-price-trend"
              :class="`is-${localPriceCard.change7dTone}`"
              :title="`近 7 日价格变化：${localPriceCard.change7dText}`"
            >{{ localPriceCard.change7dText }}</span>
          </div>
          <div class="local-price-right">
            <span
              class="local-price-confidence"
              :class="`is-${localPriceCard.confidenceLevel}`"
              :title="localPriceCard.confidenceReason"
            >
              <span class="local-price-confidence-dot" aria-hidden="true"></span>
              <span>{{ localPriceCard.confidenceLabel }}</span>
            </span>
            <button
              v-if="localPriceCard.showOfficialQueryButton"
              type="button"
              class="local-price-query-btn"
              :disabled="props.previewMode || busy"
              :title="props.previewMode ? '预览模式不会发起查询' : '按需发起官方市集实时挂单查询'"
              @click="rerun"
            >查官方挂单</button>
          </div>
        </div>
        <div class="local-price-meta">
          <span>{{ localPriceCard.sourceMetaText }}</span>
          <span v-if="localPriceCard.hintText" class="local-price-hint">{{ localPriceCard.hintText }}</span>
        </div>
      </section>

      <div v-if="affixPatchHintText" class="affix-patch-hint" role="note" aria-live="polite">
        <span class="affix-patch-hint-badge">补丁提示</span>
        <div class="affix-patch-hint-body">
          <span class="affix-patch-hint-text">{{ affixPatchHintText }}</span>
          <div v-if="showTopPatchHintLocalizationTip" class="builtin-localization-hint builtin-localization-hint--inline">
            <span>{{ BUILTIN_LOCALIZATION_HINT_TEXT }}</span>
            <button
              type="button"
              class="builtin-localization-link"
              :disabled="props.previewMode || errorActionPending"
              @click="openGameLocalization"
            >{{ BUILTIN_LOCALIZATION_LINK_LABEL }}</button>
          </div>
        </div>
      </div>

      <section v-if="state.status === 'identity-required'" class="panel identity-resolver">
        <h3>请选择未鉴定传奇</h3>
        <p>{{ gameText(state.model.identityResolution?.baseType) }} 可能对应以下物品：</p>
        <button
          v-for="candidate in state.model.identityResolution?.candidates || []"
          :key="candidate.key"
          class="candidate"
          :disabled="busy"
          @click="resolveIdentity(candidate.key)"
        >
          <img :src="candidate.imageUrl" :alt="gameText(candidate.name)" @error="useCandidatePlaceholder">
          <span class="candidate-label">
            <span class="candidate-title">
              <strong>{{ gameText(candidate.name) }}</strong>
              <span v-if="candidate.legacy" class="legacy-tag">{{ gameText('遗产') }}</span>
            </span>
            <small>{{ gameText(candidate.baseType) }}</small>
          </span>
        </button>
      </section>

      <section v-if="state.model?.identityPrecision?.requiresConsent" class="panel identity-resolver">
        <p>{{ state.model.identityPrecision.message }}</p>
        <label class="check-label"><input v-model="state.model.identityPrecision.allowNameOnly" type="checkbox">仅按传奇名称查询（可能包含普通版本）</label>
      </section>

      <template v-if="state.model && !filtersCollapsed">
        <section class="panel state-filter-panel">
          <button
            class="panel-heading"
            type="button"
            :aria-expanded="!stateFiltersCollapsed"
            aria-controls="price-check-state-filters"
            @click="stateFiltersCollapsed = !stateFiltersCollapsed"
          >
            <span class="panel-heading-title" role="heading" aria-level="3">状态过滤</span>
            <el-icon class="panel-toggle-icon" :class="{ expanded: !stateFiltersCollapsed }" aria-hidden="true"><ArrowDown /></el-icon>
          </button>
          <div v-if="!stateFiltersCollapsed" id="price-check-state-filters" class="state-filter-grid">
            <label
              class="state-filter-rarity"
              :class="rarityFilterHabitClasses"
              :title="rarityFilterTooltipText"
              @contextmenu.prevent="canPinRarityHabit && openHabitMenu($event, buildRarityHabitTarget())"
            >
              <span class="state-filter-label" :title="rarityFilterTooltipText">
                <span class="state-filter-label-text">{{ gameText('稀有度') }}</span>
                <span v-if="rarityFilterMeta?.source === 'pinned'" class="state-habit-dot pinned" aria-hidden="true"></span>
                <span v-else-if="rarityFilterMeta?.source === 'learned'" class="state-habit-dot learned" aria-hidden="true"></span>
              </span>
              <el-select v-model="rarityFilterModel" popper-class="poe-price-select-popper" :show-arrow="false" :offset="2">
                <el-option
                  v-for="option in rarityOptions"
                  :key="option.value"
                  :label="option.value === 'any' ? '任意' : gameText(option.label)"
                  :value="option.value"
                />
              </el-select>
            </label>
            <label
              v-for="definition in stateDefinitions"
              :key="definition.key"
              :class="stateFilterHabitClasses(definition.key)"
              :title="stateFilterTooltip(definition)"
              @contextmenu.prevent="openHabitMenu($event, buildStateHabitTarget(definition))"
            >
              <span class="state-filter-label" :title="stateFilterTooltip(definition)">
                <span class="state-filter-label-text">{{ gameText(definition.label) }}</span>
                <span v-if="stateFilterMeta(definition.key)?.source === 'pinned'" class="state-habit-dot pinned" aria-hidden="true"></span>
                <span v-else-if="stateFilterMeta(definition.key)?.source === 'learned'" class="state-habit-dot learned" aria-hidden="true"></span>
              </span>
              <el-select v-model="state.model.stateFilters[definition.key]" popper-class="poe-price-select-popper" :show-arrow="false" :offset="2">
                <el-option label="任意" value="any" />
                <el-option label="是" value="true" />
                <el-option label="否" value="false" />
              </el-select>
            </label>
          </div>
        </section>

        <section v-if="propertyRows.length" class="panel filter-list">
          <h3>物品属性</h3>
          <div class="property-grid">
            <div
              v-for="property in propertyRows"
              :key="property.id"
              class="filter-row property-row"
              :class="[{ enabled: property.enabled }, habitRowClasses(property.autoSelection)]"
              role="checkbox"
              :aria-checked="property.enabled"
              :title="propertyTooltip(property)"
              tabindex="0"
              @click="toggleFilter(property)"
              @keydown.enter.prevent="toggleFilter(property)"
              @keydown.space.prevent="toggleFilter(property)"
              @contextmenu.prevent="openHabitMenu($event, buildPropertyHabitTarget(property))"
            >
              <span class="filter-name" :title="propertyTooltip(property)">{{ gameText(property.label) }}</span>
              <template v-if="property.options?.length">
                <el-select v-model="property.value" class="property-option" popper-class="poe-price-select-popper" :show-arrow="false" :offset="2" @click.stop @keydown.stop>
                  <el-option v-for="option in property.options" :key="option.id" :label="gameText(option.label)" :value="option.id" />
                </el-select>
              </template>
              <template v-else>
                <el-input-number :model-value="property.min" class="number" size="small" :min="property.label === '佣兵等级' ? 1 : undefined" :max="property.label === '佣兵等级' ? 100 : undefined" :controls="false" placeholder="最小" @update:model-value="setNumericField(property, 'min', $event)" @click.stop @keydown.stop />
                <el-input-number :model-value="property.max" class="number" size="small" :min="property.label === '佣兵等级' ? 1 : undefined" :max="property.label === '佣兵等级' ? 100 : undefined" :controls="false" placeholder="最大" @update:model-value="setNumericField(property, 'max', $event)" @click.stop @keydown.stop />
              </template>
              <button
                v-if="habitEditable"
                type="button"
                class="habit-pin-btn"
                :class="habitPinButtonClasses(property.autoSelection)"
                :title="pinButtonTitle(property.autoSelection)"
                :aria-label="`固定属性：${gameText(property.label)}`"
                @click.stop="cycleHabitPin(buildPropertyHabitTarget(property))"
                @keydown.enter.stop.prevent="cycleHabitPin(buildPropertyHabitTarget(property))"
                @keydown.space.stop.prevent="cycleHabitPin(buildPropertyHabitTarget(property))"
              >
                <span v-if="showLearnedBadge(property.autoSelection)" class="habit-learned-badge">习</span>
                <svg class="habit-pin-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M5.5 2.5h5l-.8 3.6 1.8 1.9v1H4.5v-1l1.8-1.9-.8-3.6Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" :fill="isSolidPin(property.autoSelection) ? 'currentColor' : 'none'" />
                  <path d="M8 9v4.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                  <path v-if="isNeverPin(property.autoSelection)" d="M3 13L13 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
                </svg>
              </button>
            </div>
          </div>
        </section>

        <section v-if="state.model.mercenarySkillGroups?.length" class="panel mercenary-panel">
          <div class="section-heading">
            <h3>技能组</h3>
            <div class="section-actions">
              <span class="mercenary-selected-count">已选 {{ enabledMercenaryGroupCount }} 组</span>
              <button
                type="button"
                class="mini-action"
                :disabled="enabledMercenaryGroupCount === 0"
                title="取消当前佣兵凭证全部技能组与辅助勾选"
                @click="clearAllMercenaryGroups"
              >清空</button>
            </div>
          </div>
          <div v-if="enabledSupportedMercenaryGroupCount >= 2" class="mercenary-complexity-hint" role="note">
            已选 {{ enabledSupportedMercenaryGroupCount }} 个含辅助技能组；官方市集限制同时筛选的带辅助技能组数量，若提示查询过于复杂请保留 1～2 个核心组。
          </div>
          <div
            v-for="group in state.model.mercenarySkillGroups"
            :key="group.key"
            class="mercenary-group"
            :class="{ enabled: group.enabled }"
          >
            <div
              class="mercenary-skill"
              role="checkbox"
              :aria-checked="group.enabled"
              tabindex="0"
              @click="toggleMercenaryGroup(group)"
              @keydown.enter.prevent="toggleMercenaryGroup(group)"
              @keydown.space.prevent="toggleMercenaryGroup(group)"
            >
              <span class="mercenary-label">技能组</span>
              <strong>{{ gameText(group.skill.text) }}</strong>
            </div>
            <div v-if="group.supports?.length" class="mercenary-supports">
              <button
                v-for="support in group.supports"
                :key="support.key"
                type="button"
                class="mercenary-support"
                :class="{ enabled: support.enabled }"
                :aria-pressed="support.enabled"
                @click="toggleMercenarySupport(group, support)"
              >{{ gameText(support.name) }}<small v-if="support.tier">（{{ gameText('等阶') }} {{ support.tier }}）</small></button>
            </div>
            <small v-else class="mercenary-empty">此主动技能没有辅助技能</small>
          </div>
        </section>

        <section v-if="state.model.information?.length" class="panel information-panel">
          <h3>仅供参考</h3>
          <div class="information-grid">
            <span v-for="entry in state.model.information" :key="entry.id">
              {{ gameText(entry.label) }}：{{ entry.value }}{{ entry.suffix }}
            </span>
          </div>
          <small>官方过滤目录没有对应字段，不会写入查询。</small>
        </section>

        <section v-if="statRows.length || state.model.unknownStats?.length" class="panel filter-list">
          <div class="section-heading">
            <h3>词缀</h3>
            <div v-if="statRows.length" class="section-actions">
              <button type="button" class="mini-action" title="按当前物品的自动预选结果恢复词缀勾选" @click="restoreAutoStats">恢复自动</button>
              <button type="button" class="mini-action" title="取消当前物品全部词缀勾选" @click="clearAllStats">清空</button>
            </div>
          </div>
          <div
            v-for="stat in statRows"
            :key="stat.key"
            class="filter-row stat-row"
            :class="[{ enabled: stat.enabled }, habitRowClasses(stat.autoSelection)]"
            role="checkbox"
            :aria-checked="stat.enabled"
            :title="statTooltip(stat)"
            tabindex="0"
            @click="toggleFilter(stat)"
            @keydown.enter.prevent="toggleFilter(stat)"
            @keydown.space.prevent="toggleFilter(stat)"
            @contextmenu.prevent="openHabitMenu($event, buildStatHabitTarget(stat))"
          >
            <span class="stat-source" :class="statTypeClass(stat.type)">{{ typeLabel(stat.type) }}</span>
            <span class="tier" :class="{ known: stat.tier }">{{ stat.tier ? `T${stat.tier}` : '—' }}</span>
            <span class="filter-name" :title="statTooltip(stat)">
              {{ stat.displayText || gameText(stat.text) }}
              <small v-if="stat.queryVariants?.length > 1" class="equivalence-hint">已合并多个官方同文案过滤项</small>
            </span>
            <el-input-number v-if="!stat.id?.startsWith('pseudo.pseudo_logbook_')" :model-value="stat.min" class="number" size="small" :controls="false" placeholder="最小" @update:model-value="setNumericField(stat, 'min', $event)" @click.stop @keydown.stop />
            <el-input-number v-if="!stat.id?.startsWith('pseudo.pseudo_logbook_')" :model-value="stat.max" class="number" size="small" :controls="false" placeholder="最大" @update:model-value="setNumericField(stat, 'max', $event)" @click.stop @keydown.stop />
            <span v-else class="stat-spacer"></span>
            <span v-if="stat.id?.startsWith('pseudo.pseudo_logbook_')" class="stat-spacer"></span>
            <button
              v-if="habitEditable"
              type="button"
              class="habit-pin-btn"
              :class="habitPinButtonClasses(stat.autoSelection)"
              :title="pinButtonTitle(stat.autoSelection)"
              aria-label="固定此词缀筛选习惯"
              @click.stop="cycleHabitPin(buildStatHabitTarget(stat))"
              @keydown.enter.stop.prevent="cycleHabitPin(buildStatHabitTarget(stat))"
              @keydown.space.stop.prevent="cycleHabitPin(buildStatHabitTarget(stat))"
            >
              <span v-if="showLearnedBadge(stat.autoSelection)" class="habit-learned-badge">习</span>
              <svg class="habit-pin-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M5.5 2.5h5l-.8 3.6 1.8 1.9v1H4.5v-1l1.8-1.9-.8-3.6Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" :fill="isSolidPin(stat.autoSelection) ? 'currentColor' : 'none'" />
                <path d="M8 9v4.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                <path v-if="isNeverPin(stat.autoSelection)" d="M3 13L13 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
              </svg>
            </button>
          </div>
          <div v-for="unknown in state.model.unknownStats || []" :key="unknown.key || `${unknown.type}:${unknown.text}`" class="unknown-block">
            <div class="filter-row unknown">
              <span class="stat-source" :class="statTypeClass(unknown.type)">{{ typeLabel(unknown.type) }}</span>
              <span class="tier">T{{ unknown.tier || '?' }}</span>
              <span class="filter-name">{{ unknown.displayText || gameText(unknown.text) }}<small>未加入本次查询 · {{ unknown.reason }}</small></span>
              <span></span><span></span>
            </div>
            <div v-if="unknown.candidates?.length" class="stat-candidates">
              <button
                v-for="candidate in unknown.candidates"
                :key="candidate.id"
                :disabled="busy"
                :title="candidate.id"
                @click="selectStatCandidate(unknown, candidate)"
              >使用 {{ gameText(candidate.label) }}</button>
            </div>
          </div>
        </section>
      </template>

      <section v-if="state.model || state.result" class="action-row">
        <button class="primary" :disabled="props.previewMode || busy || !state.model || state.status === 'identity-required' || (state.model?.identityPrecision?.requiresConsent && !state.model.identityPrecision.allowNameOnly)" :title="props.previewMode ? '预览模式不会发起查询' : '按当前条件搜索'" @click="rerun">搜索</button>
        <button class="secondary" @click="filtersCollapsed = !filtersCollapsed">{{ filtersCollapsed ? '展开过滤器' : '折叠过滤器' }}</button>
        <button class="secondary" :disabled="props.previewMode || state.status !== 'ready' || openingOfficial" :title="props.previewMode ? '预览模式不会打开网页' : '打开官方网页市集'" @click="openOfficial">网页市集</button>
      </section>

      <div v-if="state.status === 'loading'" class="state-message" aria-live="polite">
        <div class="loading-progress-primary">{{ loadingProgressText }}</div>
        <div v-if="loadingSlowHint" class="loading-slow-hint">{{ loadingSlowHint }}</div>
      </div>
      <div v-else-if="state.status === 'error'" class="state-message error error-state-card" :data-error-reason="errorGuide.reason" role="alert">
        <div class="error-state-head">
          <span class="error-state-dot" aria-hidden="true" />
          <div class="error-state-text">{{ stateErrorText }}</div>
        </div>
        <div v-if="showErrorCardLocalizationHint" class="builtin-localization-hint" role="note">
          <span>{{ BUILTIN_LOCALIZATION_HINT_TEXT }}</span>
          <button
            type="button"
            class="builtin-localization-link"
            :disabled="props.previewMode || errorActionPending"
            @click="openGameLocalization"
          >{{ BUILTIN_LOCALIZATION_LINK_LABEL }}</button>
        </div>
        <div v-if="errorGuide.primaryAction || errorGuide.secondaryAction" class="error-recovery-actions">
          <button
            v-if="errorGuide.primaryAction"
            type="button"
            class="error-primary-btn"
            :disabled="busy || errorActionPending"
            @click="runErrorGuideAction(errorGuide.primaryAction)"
          >{{ errorActionPending ? '处理中…' : errorGuide.primaryAction.label }}</button>
          <button
            v-if="errorGuide.secondaryAction"
            type="button"
            class="mini-action error-secondary-btn"
            :disabled="busy || errorActionPending"
            @click="runErrorGuideAction(errorGuide.secondaryAction)"
          >{{ errorGuide.secondaryAction.label }}</button>
        </div>
        <div v-if="canReportError" class="error-report-actions">
          <button
            type="button"
            class="report-error-btn"
            :class="{
              'report-error-btn--subtle': isSubtleReportButton,
              reported: Boolean(reportedFeedbackId),
              reporting: reportingError
            }"
            :data-report-priority="isSubtleReportButton ? 'subtle' : 'primary'"
            :disabled="props.previewMode || reportingError || Boolean(reportedFeedbackId)"
            :title="props.previewMode ? '预览模式不会发起真实上报' : (reportedFeedbackId ? '本次错误已上报' : '自动附带物品原文与错误详情一键上报')"
            @click="reportCurrentError"
          >
            <svg v-if="reportedFeedbackId" class="report-error-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M3.2 8.4L6.4 11.6L12.8 4.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <svg v-else class="report-error-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 11.2V3.2M8 3.2L4.8 6.4M8 3.2L11.2 6.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
              <path d="M2.8 11.8V12.6C2.8 13.1 3.2 13.5 3.7 13.5H12.3C12.8 13.5 13.2 13.1 13.2 12.6V11.8" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" />
            </svg>
            <span>{{ reportButtonText }}</span>
          </button>
          <span v-if="reportedFeedbackId" class="error-report-id">编号 {{ reportedFeedbackId }}</span>
        </div>
        <div v-if="reportErrorFailure" class="error-report-failure">{{ reportErrorFailure }}</div>
        <small v-if="canReportError" class="error-feedback-hint">
          <template v-if="reportedFeedbackId">感谢反馈！可在主窗口「设置 → 问题反馈」查看处理进展。</template>
          <template v-else>一键上报将自动附带物品原文、错误码与分析规则版本，无需切出游戏。</template>
        </small>
      </div>
      <div v-if="actionError" class="state-message error" role="alert">{{ actionError }}</div>
      <div v-if="rateLimitText" class="warning rate-limit-warning" role="alert">{{ rateLimitText }}</div>

      <section v-if="state.result" class="results">
        <div class="result-heading">
          <strong>共找到 {{ state.result.total }} 个物品</strong>
          <small>已展示 {{ state.result.listings?.length || 0 }} / 最多 50 条</small>
        </div>
        <div class="result-tabs">
          <button :class="{ active: resultView === 'list' }" @click="resultView = 'list'">挂单</button>
          <button :class="{ active: resultView === 'distribution' }" @click="showDistribution">价格分布</button>
        </div>
        <template v-if="resultView === 'list'">
          <div class="listing-head">
            <span>价格</span><span>物等</span><span>状态</span><span>时间</span><span>卖家</span><span>藏身处</span>
          </div>
          <div
            v-for="{ listing, price } in displayedListings"
            :key="listing.id"
            class="listing-item"
          >
            <div
              class="listing"
              :class="{
                'has-preview': Boolean(listing.itemPreview),
                'is-expanded': isListingExpanded(listing.id),
                'is-hovered': hoveredPreview.visible && hoveredPreview.listing?.id === listing.id
              }"
              :title="listing.itemPreview ? '悬停预览装备词缀，点击可固定展开对比' : undefined"
              @wheel="scrollHoverPreview(listing, $event)"
              @mouseenter="scheduleHoverPreview(listing, $event)"
              @mouseleave="cancelHoverPreview(listing.id)"
              @click="toggleExpandedListing(listing)"
            >
              <strong
                class="listing-price"
                :class="{ 'listing-price--icon': price.hasIcon }"
                :title="price.title"
                :aria-label="price.title"
              >
                <template v-if="price.hasIcon">
                  <span class="listing-price-amount">{{ price.amountText }}</span>
                  <span class="listing-price-times" aria-hidden="true">×</span>
                  <img
                    class="listing-currency-icon"
                    :src="price.iconSrc"
                    :alt="price.currencyName"
                    :title="price.title"
                    decoding="async"
                    @error="handleCurrencyIconError(price.iconSrc)"
                  >
                </template>
                <template v-else>{{ price.fallbackText }}</template>
              </strong>
              <span class="listing-ilvl">{{ listing.itemLevel || '—' }}</span>
              <span class="listing-status" :class="{ instant: listing.instantBuyout }">{{ statusLabel(listing) }}</span>
              <span class="listing-time">{{ relativeTime(listing.indexed) }}</span>
              <span class="seller" :title="listing.seller || '未知'">{{ listing.seller || '未知' }}</span>
              <span class="hideout-cell" @mouseenter="clearHoverPreviewImmediately" @click.stop>
                <button
                  v-if="listing.hasHideoutToken"
                  type="button"
                  class="travel-btn"
                  :class="{ travelling: travellingListingId === listing.id }"
                  :disabled="Boolean(travellingListingId)"
                  aria-label="进藏身处"
                  :aria-busy="travellingListingId === listing.id"
                  :title="props.previewMode ? '预览模式不会发起真实传送' : '进藏身处 · 直接前往卖家藏身处购买'"
                  @click.stop="handleTravelToHideout(listing)"
                >
                  <svg v-if="travellingListingId !== listing.id" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M1 11 12 2l5 4V4h3v5l3 2-1.5 2L12 5.5 2.5 13ZM5 12l7-5 7 5v9h-5v-7h-4v7H5Z" />
                  </svg>
                  <span>{{ travellingListingId === listing.id ? '传送中…' : '进藏身处' }}</span>
                </button>
                <span
                  v-else
                  class="travel-unavailable"
                  title="普通在线挂单暂不支持直传藏身处"
                >-</span>
              </span>
            </div>
            <div v-if="isListingExpanded(listing.id) && listing.itemPreview" class="listing-inline-drawer" @click.stop>
              <ListingItemPreviewCard
                :preview="listing.itemPreview"
                :language="overlayLanguage"
                :matched-stat-ids="matchedStatIds"
                :matched-mod-texts="matchedModTexts"
                inline
                pinned
              />
            </div>
          </div>
          <button
            v-if="(state.result.listings?.length || 0) < Math.min(50, state.result.total || 0)"
            class="load-more"
            :disabled="busy"
            @click="loadMore"
          >加载更多</button>
        </template>
        <template v-else>
          <div class="distribution-summary">
            <span>
              已分析 {{ state.result.distribution?.usable || 0 }} 个有效卖家样本
              · 已抓取 {{ state.result.distribution?.fetched || 0 }} / {{ state.result.distribution?.target || 100 }}
              <span v-if="distributionLoading"> · 加载中…</span>
            </span>
            <button
              v-if="canLoadMoreDistribution"
              type="button"
              class="mini-action distribution-load-btn"
              :disabled="props.previewMode || distributionLoading"
              @click="loadDistributionManually"
            >{{ state.rateLimit ? '继续抓取' : '加载全部样本' }}</button>
          </div>
          <div
            v-for="{ group, price, divineEquivalent, title } in displayedDistributionGroups"
            :key="group.key"
            class="distribution-row"
            :class="{ highest: group.highest }"
          >
            <div class="distribution-label">
              <strong class="distribution-price" :title="title" :aria-label="title">
                <span class="distribution-price-main">
                  <template v-if="price.hasIcon">
                    <span class="listing-price-amount">{{ price.amountText }}</span>
                    <span class="listing-price-times" aria-hidden="true">×</span>
                    <img
                      class="listing-currency-icon distribution-currency-icon"
                      :src="price.iconSrc"
                      :alt="price.currencyName"
                      :title="price.title"
                      decoding="async"
                      @error="handleCurrencyIconError(price.iconSrc)"
                    >
                  </template>
                  <template v-else>{{ price.fallbackText }}</template>
                </span>
                <span v-if="divineEquivalent" class="distribution-equiv">
                  <span>（≈</span>
                  <template v-if="divineEquivalent.hasIcon">
                    <span class="listing-price-amount">{{ divineEquivalent.amountText }}</span>
                    <span class="listing-price-times" aria-hidden="true">×</span>
                    <img
                      class="listing-currency-icon distribution-currency-icon"
                      :src="divineEquivalent.iconSrc"
                      :alt="divineEquivalent.currencyName"
                      :title="divineEquivalent.title"
                      decoding="async"
                      @error="handleCurrencyIconError(divineEquivalent.iconSrc)"
                    >
                  </template>
                  <template v-else>{{ divineEquivalent.fallbackText }}</template>
                  <span>）</span>
                </span>
              </strong>
              <span>{{ group.count }} 条 · {{ group.percent }}%</span>
              <small v-if="group.divineCount || group.chaosCount">D {{ group.divineCount }} / C {{ group.chaosCount }}</small>
            </div>
            <div class="distribution-track"><span :style="{ width: `${Math.max(group.percent, 1)}%` }"></span></div>
          </div>
          <p class="distribution-note">{{ state.result.distribution?.disclaimer }}</p>
        </template>
      </section>

      <div v-if="state.catalog?.warning" class="warning catalog-warning">
        <span>{{ state.catalog.warning }}</span>
        <button v-if="state.catalog.degraded && !state.catalog.loading" :disabled="busy" @click="retryCatalog">重试目录</button>
      </div>
      <div v-if="state.catalog" class="catalog-status">
        目录：{{ state.catalog.provider === 'official' ? '官方' : '内置' }}
        · {{ state.catalog.gameVersion || '未知版本' }}
        · {{ state.catalog.counts?.stats || 0 }} 条词缀
        <template v-if="overlayRulesText"> · {{ overlayRulesText }}</template>
      </div>
      <footer class="overlay-footer">
        <span class="footer-hints">悬停/点击挂单看属性 · 点击词缀开关筛选 · <kbd class="overlay-kbd">Esc</kbd> 关闭 · 拖动顶栏移动</span>
        <span class="disclaimer">挂单参考，不代表成交价</span>
      </footer>
    </main>
    <div v-else-if="!props.previewMode && (visibleIdleFallback || idleSelfHealPending || idleSelfHealRetrying)" class="content overlay-empty-fallback" aria-live="polite">
      <section class="panel parsing-skeleton">
        <div class="parsing-header">
          <strong class="parsing-title">{{ (idleSelfHealPending || idleSelfHealRetrying) ? '正在同步查价状态…' : '查价内容尚未同步' }}</strong>
        </div>
        <div class="parsing-status">若未自动刷新，请回到游戏重新按查价快捷键重试。</div>
        <div class="error-recovery-actions">
          <button type="button" class="mini-action" :disabled="idleSelfHealPending" @click="triggerIdleSelfHeal({ manual: true })">重新同步</button>
          <button type="button" class="mini-action" @click="close">关闭返回游戏</button>
        </div>
      </section>
    </div>

    <div
      v-if="hoveredPreview.visible && hoveredPreview.listing?.itemPreview && !isListingExpanded(hoveredPreview.listing.id)"
      ref="hoverPreviewRef"
      class="listing-hover-popover"
      :style="hoverPopoverStyle"
      aria-live="polite"
    >
      <ListingItemPreviewCard
        :preview="hoveredPreview.listing.itemPreview"
        :language="overlayLanguage"
        :matched-stat-ids="matchedStatIds"
        :matched-mod-texts="matchedModTexts"
      />
    </div>

    <div
      v-if="habitMenu.visible"
      ref="habitMenuRef"
      class="habit-context-menu"
      :style="{ left: `${habitMenu.x}px`, top: `${habitMenu.y}px` }"
      role="menu"
      @click.stop
      @contextmenu.prevent
    >
      <div class="habit-menu-header">
        <strong>{{ habitMenu.title }}</strong>
        <small v-if="currentHabitScope?.label">{{ currentHabitScope.label }}</small>
      </div>
      <template v-for="(item, index) in habitMenu.items" :key="item.id || index">
        <div v-if="item.divider" class="habit-menu-divider" role="separator"></div>
        <button
          v-else
          type="button"
          class="habit-menu-item"
          :class="{ active: item.active, danger: item.danger }"
          role="menuitem"
          @click="runHabitMenuAction(item)"
        >
          <span>{{ item.label }}</span>
          <span v-if="item.active" class="habit-menu-check">✓</span>
        </button>
      </template>
    </div>
  </div>
  <PriceCheckSourceWing
    v-if="props.previewMode && sideWingVisible"
    class="overlay-side-wing"
    :item-source="currentItemSource"
    :side="sideWingSide"
    :auto-expand="autoExpandSourceWing"
    :preview-mode="props.previewMode"
    :overrides-override="props.previewBossProfitOverrides"
    @close="collapseSourceWing"
    @toggle-auto-expand="setAutoExpandSourceWing"
    @open-boss-profit="openBossProfitFromSource"
  />
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, toRaw, watch } from 'vue'
import { ArrowDown } from '@element-plus/icons-vue'
import thaumaturgicDustIcon from './art/thaumaturgic-dust.png'
import { electronApi } from '@/api/electron'
import { currentServer } from '@/utils/serverContext.js'
import { useOverlayFontScale } from '@/composables/useOverlayFontScale'
import { PRICE_CHECK_RARITY_OPTIONS, PRICE_CHECK_STATE_FILTERS, PRICE_CHECK_STAT_TYPES } from '../../../shared/priceCheckMetadata.js'
import { shouldShowErrorFeedbackButton } from '../../../shared/errorFeedbackPolicy.js'
import ListingItemPreviewCard from './ListingItemPreviewCard.vue'
import PriceCheckSourceWing from './PriceCheckSourceWing.vue'
import { serverStorage } from '../../../shared/serverStorage.js'
import { SOURCE_WING_AUTO_EXPAND_STORAGE_KEY } from '../../../shared/itemSource.js'
import { formatAnalysisRulesTag, normalizeAnalysisRulesInfo } from './priceCheckErrorReport.js'
import { buildPriceCheckErrorGuide, formatPriceCheckRateLimit } from './priceCheckErrorGuide.js'
import { BUILTIN_LOCALIZATION_HINT_TEXT, BUILTIN_LOCALIZATION_LINK_LABEL, shouldShowBuiltinLocalizationHint } from '../../../shared/localizationCompatibilityHint.js'
import { clearSelectionForStats, formatPropertyTooltip, formatStatTooltip, priceCheckHabitUi, restoreAutoSelectionForStats } from './priceCheckAutoSelectionUi.js'
import { createDistributionLoadController, shouldShowManualDistributionLoad } from './priceCheckDistributionUi.js'
import { resolvePriceCurrencyDefaultLabel, resolvePriceDisplay } from './priceCurrencyIcons.js'
const { AUTO_LEARNABLE_STAT_TYPES, HABIT_PIN_MODES, HABIT_SOURCES, formatRarityHabitLabel, formatRarityValueLabel, formatStateHabitLabel, formatStateValueLabel, formatStatTypeHabitLabel, makeRarityHabitKey, makeStateHabitKey, normalizeStatDisplayLabel, resolveHabitScope, resolveStatHabitKey, resolveStatTypeHabitKey, formatIdentityTooltip, formatPinButtonTitle, formatRarityFilterTooltip, formatStateFilterTooltip, nextPinMode } = priceCheckHabitUi

const props = defineProps({
  previewMode: { type: Boolean, default: false },
  previewState: { type: Object, default: null },
  previewOptions: { type: Object, default: null },
  previewWingExpanded: { type: Boolean, default: false },
  previewWingSide: { type: String, default: 'right' },
  previewBossProfitOverrides: { type: Object, default: null }
})
useOverlayFontScale('priceCheck', {
  applyToRoot: !props.previewMode,
  enabled: !props.previewMode
})

function clonePreviewInput(value) {
  return value == null ? value : structuredClone(toRaw(value))
}

function normalizeSnapshotStateFilters(snapshot) {
  const model = snapshot?.model
  if (!model || typeof model !== 'object') return snapshot
  const existing = model.stateFilters && typeof model.stateFilters === 'object' ? model.stateFilters : {}
  const normalized = { ...existing }
  for (const { key } of PRICE_CHECK_STATE_FILTERS) {
    const value = normalized[key]
    if (value !== 'any' && value !== 'true' && value !== 'false') {
      normalized[key] = 'any'
    }
  }
  model.stateFilters = normalized
  return snapshot
}

const state = ref(props.previewMode ? clonePreviewInput(props.previewState) : null)
normalizeSnapshotStateFilters(state.value)
const gameText = value => state.value?.model?.presentation?.texts?.[value] || value
const mapRewardIds = new Set([
  'pseudo.pseudo_map_more_map_drops',
  'pseudo.pseudo_map_more_scarab_drops',
  'pseudo.pseudo_map_more_thread_drops',
  'pseudo.pseudo_map_more_currency_drops',
  'pseudo.pseudo_map_more_card_drops'
])
// 奖励沿用官方 pseudo 查询模型，界面归入物品属性；保留原对象以同步编辑。
const propertyRows = computed(() => [
  ...(state.value?.model?.properties || []),
  ...(state.value?.model?.stats || []).filter((stat) => mapRewardIds.has(stat.id))
])
const statRows = computed(() => (state.value?.model?.stats || []).filter((stat) => !mapRewardIds.has(stat.id)))
const busy = ref(false)
const errorActionPending = ref(false)
const openingOfficial = ref(false)
const reportingError = ref(false)
const reportErrorFailure = ref('')
const localReportedFeedbackId = ref('')
const actionError = ref('')
const travellingListingId = ref(null)
const overlayShellRef = ref(null)
const hoverPreviewRef = ref(null)
const expandedListingIds = ref(new Set())
const failedCurrencyIconSrcs = ref(new Set())
function handleCurrencyIconError(src) {
  if (!src || failedCurrencyIconSrcs.value.has(src)) return
  const next = new Set(failedCurrencyIconSrcs.value)
  next.add(src)
  failedCurrencyIconSrcs.value = next
}
const hoveredPreview = reactive({
  visible: false,
  listing: null,
  x: 12,
  y: 12,
  width: 380,
  maxHeight: 420
})
let hoverPreviewTimer = null
watch(() => [state.value?.status, state.value?.result?.queryId, state.value?.errorEntryId, state.value?.error?.message, state.value?.errorFeedbackCount, state.value?.consecutiveCaptureEmptyCount], () => {
  actionError.value = ''
  reportErrorFailure.value = ''
  localReportedFeedbackId.value = ''
  travellingListingId.value = null
  expandedListingIds.value = new Set()
  clearHoverPreviewImmediately()
})
const filtersCollapsed = ref(false)
const stateFiltersCollapsed = ref(false)
const resultView = ref('list')
const distributionLoading = ref(false)
const queryOptions = reactive({
  status: 'available',
  listed: 'any',
  currency: 'any',
  collapseListings: false,
  autoLoadDistribution: true,
  initialSelection: 'auto',
  ...(props.previewMode && props.previewOptions ? clonePreviewInput(props.previewOptions) : {})
})
let removeListener
let removeSettingsListener
let removeSideWingStateListener
let settingsRevision = 0
let renderGeneration = 0
let activeDisplayGeneration = null
let latestSnapshotVersion = 0
let snapshotMutationSeq = 0
let receivedOverlayPush = false
let isUnmounted = false
const visibleIdleFallback = ref(false)
const idleSelfHealPending = ref(false)
const idleSelfHealRetrying = ref(false)
const IDLE_SELF_HEAL_RETRY_DELAYS_MS = [80, 200, 400, 800]
let idleSelfHealTimer = null
let idleSelfHealAttemptCount = 0

function clearIdleSelfHealTimer() {
  if (idleSelfHealTimer) {
    clearTimeout(idleSelfHealTimer)
    idleSelfHealTimer = null
  }
  idleSelfHealRetrying.value = false
}

function resetVisibleIdleFallback() {
  clearIdleSelfHealTimer()
  visibleIdleFallback.value = false
  idleSelfHealPending.value = false
  idleSelfHealAttemptCount = 0
}

function isIdleOverlayState() {
  return !state.value || state.value.status === 'idle'
}

function isDocumentHidden() {
  return typeof document !== 'undefined' && Boolean(document.hidden)
}

async function triggerIdleSelfHeal({ manual = false } = {}) {
  if (props.previewMode || isUnmounted || idleSelfHealPending.value) return
  clearIdleSelfHealTimer()
  if (manual) {
    idleSelfHealAttemptCount = 0
  }
  const startSeq = snapshotMutationSeq
  idleSelfHealPending.value = true
  try {
    const response = await electronApi.priceCheck.getOverlayState()
    if (isUnmounted) return
    if (isDocumentHidden()) {
      resetVisibleIdleFallback()
      return
    }
    // 在途期间已有实时推送或显式 idle reset 到达，绝不可用滞后的 getOverlayState 回包覆写或复活旧状态。
    if (snapshotMutationSeq !== startSeq || !isIdleOverlayState()) {
      if (!isIdleOverlayState()) resetVisibleIdleFallback()
      return
    }
    if (response?.success && response.data && response.data.status !== 'idle') {
      let applied = await applySnapshot(response.data, response.presentation, { fromLoad: true })
      if (
        !applied
        && !isUnmounted
        && !isDocumentHidden()
        && snapshotMutationSeq === startSeq
        && isIdleOverlayState()
      ) {
        applied = await applySnapshot(response.data, response.presentation, { fromLoad: true, force: true })
      }
      if (applied && !isIdleOverlayState()) {
        return
      }
      if (isUnmounted || isDocumentHidden() || snapshotMutationSeq !== startSeq || !isIdleOverlayState()) {
        return
      }
    }
    if (!isUnmounted && typeof document !== 'undefined' && !document.hidden && isIdleOverlayState()) {
      if (!manual && idleSelfHealAttemptCount < IDLE_SELF_HEAL_RETRY_DELAYS_MS.length) {
        visibleIdleFallback.value = true
        scheduleVisibleIdleSelfHeal()
        return
      }
      visibleIdleFallback.value = true
    }
  } catch (error) {
    if (isUnmounted) return
    if (isDocumentHidden()) {
      resetVisibleIdleFallback()
      return
    }
    if (snapshotMutationSeq !== startSeq || !isIdleOverlayState()) {
      if (!isIdleOverlayState()) resetVisibleIdleFallback()
      return
    }
    actionError.value = error?.message || '读取查价浮窗状态失败'
    if (typeof document !== 'undefined' && !document.hidden && isIdleOverlayState()) {
      if (!manual && idleSelfHealAttemptCount < IDLE_SELF_HEAL_RETRY_DELAYS_MS.length) {
        visibleIdleFallback.value = true
        scheduleVisibleIdleSelfHeal()
        return
      }
      visibleIdleFallback.value = true
    }
  } finally {
    idleSelfHealPending.value = false
  }
}

function scheduleVisibleIdleSelfHeal() {
  if (props.previewMode || isUnmounted || typeof document === 'undefined') return
  if (document.hidden || !isIdleOverlayState()) {
    resetVisibleIdleFallback()
    return
  }
  if (idleSelfHealAttemptCount >= IDLE_SELF_HEAL_RETRY_DELAYS_MS.length) {
    idleSelfHealRetrying.value = false
    visibleIdleFallback.value = true
    return
  }
  if (idleSelfHealTimer) return
  const delayMs = IDLE_SELF_HEAL_RETRY_DELAYS_MS[idleSelfHealAttemptCount]
  idleSelfHealRetrying.value = true
  idleSelfHealTimer = setTimeout(() => {
    idleSelfHealTimer = null
    idleSelfHealRetrying.value = false
    if (isUnmounted || document.hidden || !isIdleOverlayState()) {
      resetVisibleIdleFallback()
      return
    }
    idleSelfHealAttemptCount += 1
    void triggerIdleSelfHeal({ manual: false })
  }, delayMs)
}

function handleDocumentVisibilityChange() {
  if (isUnmounted || typeof document === 'undefined') return
  if (document.hidden) {
    resetVisibleIdleFallback()
    return
  }
  if (isIdleOverlayState()) {
    idleSelfHealAttemptCount = 0
    scheduleVisibleIdleSelfHeal()
  }
}

const stateDefinitions = PRICE_CHECK_STATE_FILTERS
const rarityOptions = PRICE_CHECK_RARITY_OPTIONS
const rarityFilterModel = computed({
  get: () => state.value?.model?.rarityFilter || 'any',
  set: (value) => {
    if (state.value?.model) state.value.model.rarityFilter = value
  }
})
const rarityFilterMeta = computed(() => state.value?.model?.rarityFilterAutoSelection || null)
const canPinRarityHabit = computed(() => Boolean(makeRarityHabitKey(state.value?.model?.item?.rarity)))
const rarityFilterHabitClasses = computed(() => ({
  'state-habit-pinned': rarityFilterMeta.value?.source === HABIT_SOURCES.PINNED,
  'state-habit-learned': rarityFilterMeta.value?.source === HABIT_SOURCES.LEARNED
}))
const rarityFilterTooltipText = computed(() => (
  formatRarityFilterTooltip(gameText('稀有度'), rarityFilterMeta.value, canPinRarityHabit.value)
))
const overlayLanguage = computed(() => {
  const lang = state.value?.model?.presentation?.language
  if (lang === 'en' || lang === 'tw' || lang === 'cn') return lang
  return 'cn'
})
const currentDustLabel = computed(() => (
  overlayLanguage.value === 'en' ? 'Thaumaturgic Dust' : (overlayLanguage.value === 'tw' ? '奇術魔塵' : '奇术之尘')
))
const currentDustQ20Prefix = computed(() => (
  overlayLanguage.value === 'en' ? '20% Quality' : (overlayLanguage.value === 'tw' ? '滿品' : '满品')
))
const currentItemDust = computed(() => {
  const dust = state.value?.itemDust
  return dust && Number(dust.currentDust) > 0 ? dust : null
})
const currentItemSource = computed(() => {
  const source = state.value?.itemSource
  if (!source || source.matched !== true) return null
  if (state.value?.status === 'identity-required' || state.value?.status === 'idle') return null
  return source
})

function readAutoExpandSourceWing() {
  try {
    return serverStorage.getItem(SOURCE_WING_AUTO_EXPAND_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

const autoExpandSourceWing = ref(readAutoExpandSourceWing())
const sideWingExpanded = ref(props.previewMode ? Boolean(props.previewWingExpanded) : false)
const sideWingSide = ref(props.previewMode && props.previewWingSide === 'left' ? 'left' : 'right')
let lastSourceSignature = ''
const activeSideWingSessionId = ref(0)
let sideWingSyncSeq = 0

const sideWingVisible = computed(() => Boolean(currentItemSource.value && sideWingExpanded.value))

async function syncSideWing(expanded) {
  const target = Boolean(expanded && currentItemSource.value)
  if (props.previewMode) {
    sideWingExpanded.value = target
    return
  }
  const seq = ++sideWingSyncSeq
  const sessionId = activeSideWingSessionId.value
  sideWingExpanded.value = target
  try {
    const response = await electronApi.priceCheck.setOverlaySideWing?.({
      expanded: target,
      autoExpand: autoExpandSourceWing.value,
      ...(Number.isSafeInteger(sessionId) && sessionId > 0 ? { sessionId } : {})
    })
    if (seq !== sideWingSyncSeq) return
    if (response?.success && response.data) {
      sideWingExpanded.value = Boolean(response.data.expanded && currentItemSource.value)
      if (response.data.side === 'left' || response.data.side === 'right') {
        sideWingSide.value = response.data.side
      }
      if (typeof response.data.autoExpand === 'boolean') {
        autoExpandSourceWing.value = response.data.autoExpand
      }
    }
  } catch {
    // 窗口未就绪时忽略，避免影响主查价体验
  }
}

function toggleSourceWing() {
  if (!currentItemSource.value) return
  void syncSideWing(!sideWingExpanded.value)
}

function collapseSourceWing() {
  void syncSideWing(false)
}

function setAutoExpandSourceWing(enabled) {
  const next = Boolean(enabled)
  autoExpandSourceWing.value = next
  try {
    serverStorage.setItem(SOURCE_WING_AUTO_EXPAND_STORAGE_KEY, next ? '1' : '0')
  } catch { /* ignore storage quota failure */ }
  if (!props.previewMode) {
    void electronApi.priceCheck.setSideWingAutoExpand?.(next)
  }
  if (next && currentItemSource.value?.autoExpandEligible !== false && currentItemSource.value && !sideWingExpanded.value) {
    void syncSideWing(true)
  }
}

async function openBossProfitFromSource(variantId) {
  if (props.previewMode) return
  actionError.value = ''
  try {
    const response = await electronApi.priceCheck.openMainRoute({
      target: 'bossProfit',
      bossId: String(variantId || '').trim()
    })
    if (response?.success === false) {
      actionError.value = response?.error?.message || '打开 Boss 利润页面失败'
    }
  } catch (error) {
    actionError.value = error?.message || '打开 Boss 利润页面失败'
  }
}

watch(
  () => {
    const src = currentItemSource.value
    if (!src) return ''
    const keys = (src.bossProfitMatches || []).map((m) => `${m.variantId}:${m.itemKey}`).join(',')
    const wikiKey = src.wikiSource ? `${src.wikiSource.entityType}:${src.wikiSource.en || src.wikiSource.cn || ''}` : ''
    // 严禁将 state.status 拼入签名：同一次查价内的 loading -> ready / 重搜流转不得打断用户当前的展开或收起状态；
    // 仅拼入主进程 sideWingSessionId，确保新一轮热键查价（即便同一件物品）也能按自动展开策略重置。
    return `${activeSideWingSessionId.value}|${src.itemNameEn || src.itemNameCn || ''}|${keys}|${wikiKey}`
  },
  (sig) => {
    if (props.previewMode) return
    if (!sig) {
      lastSourceSignature = ''
      if (sideWingExpanded.value) void syncSideWing(false)
      return
    }
    if (sig !== lastSourceSignature) {
      lastSourceSignature = sig
      const eligible = currentItemSource.value?.autoExpandEligible !== false
      if (autoExpandSourceWing.value && eligible) {
        void syncSideWing(true)
      } else if (sideWingExpanded.value) {
        void syncSideWing(false)
      }
    }
  }
)
const affixPatchHintText = computed(() => (
  String(state.value?.affixPatchHint?.message || state.value?.model?.affixPatchHint?.message || '').trim()
))
function formatCompactPriceNumber(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return '0'
  if (num >= 1000) return Math.round(num).toLocaleString('en-US')
  if (num >= 100) return String(Number(num.toFixed(1)))
  if (num >= 10) return String(Number(num.toFixed(1)))
  if (num >= 1) return String(Number(num.toFixed(2)))
  return String(Number(num.toFixed(2)))
}
const localPriceCard = computed(() => {
  const quote = state.value?.localPrice
  if (!quote || !quote.matched || !(Number(quote.unitChaos) > 0)) return null
  const failed = failedCurrencyIconSrcs.value
  const unitChaos = Number(quote.unitChaos)
  const unitDivine = Number(quote.unitDivine)
  const useDivinePrimary = Number.isFinite(unitDivine) && unitDivine >= 1
  const primaryAmount = useDivinePrimary ? Number(unitDivine.toFixed(2)) : Number(unitChaos.toFixed(unitChaos >= 10 ? 1 : 2))
  const primaryCurrency = useDivinePrimary ? 'divine' : 'chaos'
  const primaryPrice = resolvePriceDisplay({
    amount: primaryAmount,
    currency: primaryCurrency,
    currencyLabel: '',
    resolvedLabel: currencyLabel(primaryCurrency),
    failedIconSrcs: failed
  })
  const secondaryText = useDivinePrimary
    ? `≈ ${formatCompactPriceNumber(unitChaos)} C`
    : (Number.isFinite(unitDivine) && unitDivine >= 0.1 ? `≈ ${formatCompactPriceNumber(unitDivine)} D` : '')

  const stackSize = Math.max(1, Math.floor(Number(quote.stackSize) || 1))
  let stackTotalText = ''
  let stackTooltip = ''
  if (stackSize > 1) {
    const totalChaos = Number(quote.totalChaos) || unitChaos * stackSize
    const totalDivine = Number(quote.totalDivine)
    if (Number.isFinite(totalDivine) && totalDivine >= 1) {
      stackTotalText = `×${stackSize} = ${formatCompactPriceNumber(totalDivine)} D`
      stackTooltip = `当前堆叠 ${stackSize} 个，总计约 ${formatCompactPriceNumber(totalChaos)} C（${formatCompactPriceNumber(totalDivine)} D）`
    } else {
      stackTotalText = `×${stackSize} = ${formatCompactPriceNumber(totalChaos)} C`
      stackTooltip = `当前堆叠 ${stackSize} 个，总计约 ${formatCompactPriceNumber(totalChaos)} C`
    }
  }

  const rawChange7d = quote.change7d
  let change7dText = ''
  let change7dTone = 'flat'
  if (rawChange7d !== null && rawChange7d !== undefined && Number.isFinite(Number(rawChange7d))) {
    const num = Number(rawChange7d)
    const formatted = Math.abs(num) >= 10 ? Math.round(num) : Number(num.toFixed(1))
    if (num > 0) {
      change7dText = `+${formatted}%`
      change7dTone = 'up'
    } else if (num < 0) {
      change7dText = `${formatted}%`
      change7dTone = 'down'
    } else {
      change7dText = '0%'
      change7dTone = 'flat'
    }
  }

  const confidenceLevel = ['high', 'medium', 'low'].includes(quote.confidence?.level)
    ? quote.confidence.level
    : 'medium'
  const confidenceLabel = String(
    quote.confidence?.label
    || (confidenceLevel === 'high' ? '高置信' : (confidenceLevel === 'low' ? '低置信' : '中置信'))
  )
  const confidenceReason = String(quote.confidence?.reason || confidenceLabel)

  const updatedPart = quote.updatedAt ? `更新于 ${relativeTime(quote.updatedAt)}` : ''
  const approxPart = quote.approximateMatch
    ? (quote.approximateVariantLabel ? `按 ${quote.approximateVariantLabel} 估算` : '近似档位估算')
    : ''
  const sourceMetaText = [
    `来源：${quote.sourceLabel || (quote.source === 'poe.ninja' ? 'poe.ninja' : '国服价格库')}`,
    updatedPart,
    approxPart
  ].filter(Boolean).join(' · ')

  const hintParts = []
  if (quote.volatilityHint) hintParts.push(quote.volatilityHint)
  else if (quote.isStale) hintParts.push('行情缓存待刷新')
  else if (quote.autoSkippedOfficialQuery && !state.value?.result && state.value?.status !== 'loading') {
    hintParts.push('0ms 本地参考价 · 未消耗官方市集频次')
  }

  const showOfficialQueryButton = Boolean(
    quote.autoSkippedOfficialQuery
    && !state.value?.result
    && state.value?.status !== 'loading'
  )

  return {
    primaryPrice,
    secondaryText,
    stackTotalText,
    stackTooltip,
    change7dText,
    change7dTone,
    confidenceLevel,
    confidenceLabel,
    confidenceReason,
    sourceMetaText,
    hintText: hintParts.join(' · '),
    showOfficialQueryButton,
    unitTooltip: `${primaryPrice.title}${secondaryText ? `（${secondaryText}）` : ''}`
  }
})
const currentItemDustTooltip = computed(() => {
  const dust = currentItemDust.value
  if (!dust) return ''
  const currentVal = formatDustNumber(dust.currentDust)
  const q20Val = dust.q20Dust > dust.currentDust ? formatDustNumber(dust.q20Dust) : ''
  if (overlayLanguage.value === 'en') {
    const parts = [`iLvl ${dust.itemLevel}`, `Quality +${dust.quality || 0}%`]
    if (dust.influencesCount > 0) parts.push(`${dust.influencesCount} Influence${dust.influencesCount > 1 ? 's' : ''}`)
    if (dust.corruptedImplicitsCount > 0) parts.push(`${dust.corruptedImplicitsCount} Corrupted Implicit${dust.corruptedImplicitsCount > 1 ? 's' : ''}`)
    const q20Part = q20Val ? ` (20% Quality ${q20Val})` : ''
    return `${currentDustLabel.value}: ${currentVal}${q20Part} · ${parts.join(' · ')}`
  }
  if (overlayLanguage.value === 'tw') {
    const parts = [`物等 ${dust.itemLevel}`, `品質 +${dust.quality || 0}%`]
    if (dust.influencesCount > 0) parts.push(`${dust.influencesCount} 種影響`)
    if (dust.corruptedImplicitsCount > 0) parts.push(`${dust.corruptedImplicitsCount} 條汙染固定屬性`)
    const q20Part = q20Val ? `（滿品 ${q20Val}）` : ''
    return `${currentDustLabel.value}：${currentVal}${q20Part} · ${parts.join(' · ')}`
  }
  const parts = [`物等 ${dust.itemLevel}`, `品质 +${dust.quality || 0}%`]
  if (dust.influencesCount > 0) parts.push(`${dust.influencesCount} 种影响`)
  if (dust.corruptedImplicitsCount > 0) parts.push(`${dust.corruptedImplicitsCount} 条腐化基底`)
  const q20Part = q20Val ? `（满品 ${q20Val}）` : ''
  return `${currentDustLabel.value}：${currentVal}${q20Part} · ${parts.join(' · ')}`
})
function formatDustNumber(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return '0'
  return Math.round(num).toLocaleString('en-US')
}
function normalizeModMatchText(text) {
  return String(text || '')
    .replace(/[+-]?\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, '')
    .toLowerCase()
}
const matchedStatIds = computed(() => {
  const ids = new Set()
  for (const stat of state.value?.model?.stats || []) {
    if (!stat?.enabled) continue
    if (stat.id) ids.add(stat.id)
    for (const variant of stat.queryVariants || []) {
      if (variant?.id) ids.add(variant.id)
    }
    for (const src of stat.sources || []) {
      if (src?.id) ids.add(src.id)
    }
  }
  return ids
})
const matchedModTexts = computed(() => {
  const texts = new Set()
  for (const stat of state.value?.model?.stats || []) {
    if (!stat?.enabled) continue
    const candidates = [stat.text, stat.displayText, stat.label]
    for (const src of stat.sources || []) {
      candidates.push(src?.text, src?.displayText)
    }
    for (const value of candidates) {
      const norm = normalizeModMatchText(value)
      if (norm) texts.add(norm)
    }
  }
  return texts
})
const hoverPopoverStyle = computed(() => ({
  left: `${hoveredPreview.x}px`,
  top: `${hoveredPreview.y}px`,
  width: `${hoveredPreview.width}px`,
  maxHeight: `${hoveredPreview.maxHeight}px`
}))

function isListingExpanded(listingId) {
  return Boolean(listingId && expandedListingIds.value.has(listingId))
}

function toggleExpandedListing(listing) {
  if (!listing?.id || !listing.itemPreview) return
  const next = new Set(expandedListingIds.value)
  if (next.has(listing.id)) {
    next.delete(listing.id)
  } else {
    next.add(listing.id)
    clearHoverPreviewImmediately()
  }
  expandedListingIds.value = next
}

let hoverPreviewGeneration = 0

function clearHoverPreviewImmediately() {
  clearTimeout(hoverPreviewTimer)
  hoverPreviewTimer = null
  hoverPreviewGeneration += 1
  hoveredPreview.visible = false
  hoveredPreview.listing = null
}

function cancelHoverPreview(listingId) {
  clearTimeout(hoverPreviewTimer)
  hoverPreviewTimer = null
  if (!listingId || hoveredPreview.listing?.id === listingId) {
    hoverPreviewGeneration += 1
    hoveredPreview.visible = false
    hoveredPreview.listing = null
  }
}

async function positionHoverPopover(anchorRect) {
  if (!anchorRect || typeof window === 'undefined') return
  const generation = ++hoverPreviewGeneration
  const shellRect = overlayShellRef.value?.getBoundingClientRect?.() || {
    left: 0,
    top: 0,
    right: window.innerWidth,
    bottom: window.innerHeight,
    width: window.innerWidth,
    height: window.innerHeight
  }
  const margin = 8
  const gap = 6
  const width = Math.min(440, Math.max(1, Math.floor(shellRect.width - margin * 2)))
  const left = Math.round(shellRect.left + Math.max(margin, (shellRect.width - width) / 2))
  const spaceAbove = Math.max(0, anchorRect.top - (shellRect.top + margin) - gap)
  const spaceBelow = Math.max(0, (shellRect.bottom - margin) - anchorRect.bottom - gap)
  const preferAbove = spaceAbove >= spaceBelow
  const maxHeight = Math.max(1, Math.floor(Math.max(spaceAbove, spaceBelow)))

  hoveredPreview.width = width
  hoveredPreview.x = left
  hoveredPreview.maxHeight = maxHeight
  hoveredPreview.y = Math.round(preferAbove ? Math.max(shellRect.top + margin, anchorRect.top - maxHeight - gap) : anchorRect.bottom + gap)

  await nextTick()
  if (generation !== hoverPreviewGeneration || !hoveredPreview.visible) return
  const popEl = hoverPreviewRef.value
  if (!popEl) return
  const popRect = popEl.getBoundingClientRect()
  if (preferAbove) {
    hoveredPreview.y = Math.round(Math.max(shellRect.top + margin, anchorRect.top - popRect.height - gap))
  } else {
    hoveredPreview.y = Math.round(Math.min(shellRect.bottom - margin - popRect.height, anchorRect.bottom + gap))
  }
}

// 悬浮卡不截获指针，长物品滚到边界后继续滚动挂单列表。
function scrollHoverPreview(listing, event) {
  const card = hoverPreviewRef.value
  if (!card || !hoveredPreview.visible || hoveredPreview.listing?.id !== listing.id || event.ctrlKey || !event.deltaY) return
  const limit = card.scrollHeight - card.clientHeight
  if (limit <= 0) return
  if (event.deltaY > 0 ? card.scrollTop >= limit - 1 : card.scrollTop <= 0) return
  event.preventDefault()
  const step = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? card.clientHeight : 1
  card.scrollTop += event.deltaY * step
}

function scheduleHoverPreview(listing, event) {
  if (!listing?.itemPreview || isListingExpanded(listing.id)) {
    clearHoverPreviewImmediately()
    return
  }
  const rowEl = event?.currentTarget
  if (!rowEl) return
  const anchorRect = rowEl.getBoundingClientRect()
  clearTimeout(hoverPreviewTimer)
  hoverPreviewTimer = setTimeout(() => {
    hoverPreviewTimer = null
    if (isListingExpanded(listing.id)) return
    hoveredPreview.listing = listing
    hoveredPreview.visible = true
    void positionHoverPopover(anchorRect)
  }, 120)
}

async function handleTravelToHideout(listing) {
  if (!listing?.id || !listing.hasHideoutToken || travellingListingId.value) return
  clearHoverPreviewImmediately()
  if (props.previewMode) {
    actionError.value = '预览模式：已模拟发送前往卖家藏身处指令'
    return
  }
  travellingListingId.value = listing.id
  actionError.value = ''
  try {
    const response = await electronApi.priceCheck.travelToHideout({
      listingId: listing.id,
      queryId: state.value?.result?.queryId || ''
    })
    if (!response?.success) {
      actionError.value = response?.error?.message || '前往卖家藏身处失败，请确认游戏在线并已登录官方市集'
    }
  } catch (error) {
    actionError.value = error?.message || '前往卖家藏身处失败，请确认游戏在线并已登录官方市集'
  } finally {
    travellingListingId.value = null
  }
}

const activeFlags = computed(() => stateDefinitions
  .filter(({ key }) => key !== 'identified' && state.value?.model?.facts?.[key])
  .map(({ label }) => gameText(label)))
const nameFilterEnabled = computed(() => {
  const identity = state.value?.model?.identity
  return !identity?.category || identity.nameEnabled !== false
})
const isBaseTypeIdentityToggle = computed(() => {
  const model = state.value?.model
  const identity = model?.identity
  const item = model?.item
  if (!model || identity?.name || item?.rarity === '传奇') return false
  if (identity?.category === 'map' || identity?.category === 'chart' || identity?.displayName) return false
  return Boolean(gameText(identity?.type || item?.baseType || item?.name))
})
const toggleableIdentityName = computed(() => {
  const model = state.value?.model
  const identity = model?.identity
  const item = model?.item
  if (identity?.name) return gameText(identity.displayName || identity.name)
  if (item?.rarity === '传奇') return ''
  if (identity?.category === 'map' || identity?.category === 'chart' || identity?.displayName) return ''
  return gameText(identity?.type || item?.baseType || item?.name) || ''
})
const identityMetaText = computed(() => {
  const model = state.value?.model
  if (!model) return ''
  const identity = model.identity
  const item = model.item || {}
  let detailLabel = ''
  if (isBaseTypeIdentityToggle.value) {
    const renderedItemName = String(gameText(item.name) || '').trim()
    const renderedBaseName = String(toggleableIdentityName.value || '').trim()
    detailLabel = renderedItemName && renderedItemName !== renderedBaseName ? renderedItemName : ''
  } else {
    detailLabel = String(gameText(item.baseType) || '').trim()
  }
  return [
    gameText(item.rarity),
    gameText(identity?.categoryLabel || item.category || '未知大类'),
    detailLabel,
    gameText(state.value?.league)
  ].map((part) => String(part || '').trim()).filter(Boolean).join(' · ')
})
const canToggleName = computed(() => Boolean(
  toggleableIdentityName.value && state.value?.model?.identity?.category
))
function formatRateLimit(error) {
  if (!error) return ''
  return formatPriceCheckRateLimit(error, { serverId: currentServer.id }) || '官方接口限制请求频率，但未提供恢复时间'
}
const NON_REPORTABLE_ERROR_CODES = new Set([
  'RATE_LIMITED',
  'QUERY_TOO_COMPLEX',
  'UNAUTHENTICATED',
  'SESSION_EXPIRED',
  'PRICE_CHECK_DISABLED',
  'UNSUPPORTED_POE2_ITEM',
  'LOCALIZATION_UNAVAILABLE',
  'SERVER_MISMATCH',
  'SERVER-MISMATCH',
  'LEAGUE_MISSING',
  'NO_LEAGUE',
  'CONFIGURATION_REQUIRED'
])
const NON_REPORTABLE_FAILURE_REASONS = new Set([
  'server_mismatch',
  'unauthenticated',
  'session_expired',
  'league_missing',
  'unsupported_item',
  'query_too_complex'
])
const enabledMercenaryGroupCount = computed(() => (
  (state.value?.model?.mercenarySkillGroups || []).filter((group) => group?.enabled).length
))
const enabledSupportedMercenaryGroupCount = computed(() => (
  (state.value?.model?.mercenarySkillGroups || []).filter((group) => (
    group?.enabled && (group.supports || []).some((support) => support?.enabled)
  )).length
))
const loadingProgressText = computed(() => {
  const progress = state.value?.loadingProgress
  if (!progress || typeof progress !== 'object') return '正在查询官方挂单…'
  if (typeof progress.message === 'string' && progress.message.trim()) return progress.message.trim()
  if (progress.stage === 'fetching' && Number.isFinite(Number(progress.matchedTotal))) {
    const total = Math.max(0, Number(progress.matchedTotal))
    const count = Math.max(0, Number(progress.fetchingCount) || 0)
    return count > 0
      ? `已找到 ${total} 个挂单，正在拉取前 ${count} 条详情…`
      : `已找到 ${total} 个挂单，正在整理结果…`
  }
  return '正在搜索官方市集挂单…'
})
const loadingSlowHint = computed(() => {
  const progress = state.value?.loadingProgress
  if (!progress || typeof progress !== 'object') return ''
  return typeof progress.slowHint === 'string' ? progress.slowHint.trim() : ''
})
const errorGuide = computed(() => {
  if (state.value?.status !== 'error') {
    return buildPriceCheckErrorGuide({ error: null })
  }
  return buildPriceCheckErrorGuide({
    error: state.value?.error,
    failureReason: state.value?.failureReason || '',
    failureStage: state.value?.failureStage || '',
    currentServerId: currentServer.id,
    hasModel: Boolean(state.value?.model),
    hasLastItemText: Boolean(state.value?.hasLastItemText),
    enabledMercenaryGroupCount: enabledMercenaryGroupCount.value
  })
})
const stateErrorText = computed(() => state.value?.error?.code === 'RATE_LIMITED'
  ? formatRateLimit(state.value.error)
  : (errorGuide.value.message || state.value?.error?.message || ''))
const showErrorCardLocalizationHint = computed(() => (
  state.value?.status === 'error' && shouldShowBuiltinLocalizationHint({
    serverId: currentServer.id,
    ownLocalizationApplied: state.value?.ownLocalizationApplied === true,
    isErrorContext: true,
    failureReason: errorGuide.value.reason,
    failureStage: state.value?.failureStage || '',
    errorCode: state.value?.error?.code || '',
    hasAffixPatchHint: Boolean(affixPatchHintText.value)
  })
))
const showTopPatchHintLocalizationTip = computed(() => (
  Boolean(affixPatchHintText.value)
  && !showErrorCardLocalizationHint.value
  && shouldShowBuiltinLocalizationHint({
    serverId: currentServer.id,
    ownLocalizationApplied: state.value?.ownLocalizationApplied === true,
    isErrorContext: false,
    hasAffixPatchHint: true
  })
))
const isSubtleReportButton = computed(() => (
  state.value?.status === 'error' && errorGuide.value.preferReport === false
))
const canReportError = computed(() => {
  if (state.value?.status !== 'error') return false
  const code = String(state.value?.error?.code || '').trim().toUpperCase()
  if (NON_REPORTABLE_ERROR_CODES.has(code)) return false
  if (NON_REPORTABLE_FAILURE_REASONS.has(errorGuide.value.reason)) return false
  if (errorGuide.value.reason === 'affix_patch_suspected') return true
  const rawCount = state.value?.errorFeedbackCount
    ?? state.value?.error?.details?.feedbackOccurrenceCount
  const occurrenceCount = Number(rawCount)
  if (code === 'CLIPBOARD_CAPTURE_EMPTY') {
    const rawConsecutive = state.value?.consecutiveCaptureEmptyCount
      ?? state.value?.error?.details?.consecutiveCount
    const parsedConsecutive = Number(rawConsecutive)
    const consecutiveCount = Number.isFinite(parsedConsecutive) && parsedConsecutive > 0
      ? Math.floor(parsedConsecutive)
      : 0
    return shouldShowErrorFeedbackButton({
      feature: 'priceCheck',
      errorCode: code,
      occurrenceCount: Number.isFinite(occurrenceCount) && occurrenceCount > 0 ? Math.floor(occurrenceCount) : consecutiveCount,
      consecutiveCount
    })
  }
  return shouldShowErrorFeedbackButton({
    feature: 'priceCheck',
    errorCode: code,
    occurrenceCount: Number.isFinite(occurrenceCount) && occurrenceCount > 0 ? Math.floor(occurrenceCount) : 1
  })
})
const reportedFeedbackId = computed(() => (
  String(localReportedFeedbackId.value || state.value?.reportedFeedbackId || '')
))
const reportButtonText = computed(() => {
  if (reportingError.value) return '正在上报错误…'
  if (reportedFeedbackId.value) return '已上报错误'
  if (reportErrorFailure.value) return '重试上报错误'
  return '一键上报错误'
})
const overlayRulesText = computed(() => {
  const info = normalizeAnalysisRulesInfo(state.value?.rules)
  return info ? formatAnalysisRulesTag(info) : ''
})
const rateLimitText = computed(() => formatRateLimit(state.value?.rateLimit))

async function openGameLocalization() {
  if (props.previewMode || errorActionPending.value) return
  actionError.value = ''
  errorActionPending.value = true
  try {
    const result = await electronApi.priceCheck.openMainRoute('localization')
    if (result && !result.success) {
      actionError.value = result?.error?.message || '无法切回主窗口'
    }
  } catch (error) {
    actionError.value = error?.message || '操作失败，请重试'
  } finally {
    errorActionPending.value = false
  }
}

async function runErrorGuideAction(action) {
  if (!action || errorActionPending.value) return
  actionError.value = ''
  if (action.type === 'clear-mercenary') {
    clearAllMercenaryGroups()
    return
  }
  if (action.type === 'simplify-retry') {
    const stats = state.value?.model?.stats || []
    let disabledCount = 0
    for (let i = stats.length - 1; i >= 0 && disabledCount < 3; i -= 1) {
      if (stats[i]?.enabled) {
        stats[i].enabled = false
        disabledCount += 1
      }
    }
    if (disabledCount === 0 && state.value?.model?.properties?.length) {
      for (const prop of state.value.model.properties) {
        if (prop?.enabled) prop.enabled = false
      }
    }
    if (!props.previewMode) await rerun()
    return
  }
  if (action.type === 'rerun') {
    await rerun()
    return
  }
  if (action.type === 'open-official') {
    await openOfficial()
    return
  }
  if (action.type === 'close-return-game') {
    if (!props.previewMode) await close()
    return
  }
  if (props.previewMode) return
  errorActionPending.value = true
  try {
    if (action.type === 'retry-capture') {
      const response = await electronApi.priceCheck.retryCapture()
      if (response?.success === false) {
        actionError.value = response?.error?.message || '重试查价失败'
      }
      return
    }
    if (action.type === 'switch-server') {
      const targetId = action.targetServerId
      if (!targetId || !window.electronAPI?.switchServerMode) {
        actionError.value = '当前环境不支持切服重启'
        return
      }
      const result = await window.electronAPI.switchServerMode(targetId)
      if (result && !result.success) {
        actionError.value = result?.error?.message || result?.error || '切换区服失败'
      }
      return
    }
    if (action.type === 'open-account' || action.type === 'open-league') {
      const target = action.type === 'open-account' ? 'account' : 'league'
      const result = await electronApi.priceCheck.openMainRoute(target)
      if (result && !result.success) {
        actionError.value = result?.error?.message || '无法切回主窗口'
      }
    }
  } catch (error) {
    actionError.value = error?.message || '操作失败，请重试'
  } finally {
    errorActionPending.value = false
  }
}

async function reportCurrentError() {
  if (props.previewMode || reportingError.value || reportedFeedbackId.value) return
  reportingError.value = true
  reportErrorFailure.value = ''
  try {
    const response = await electronApi.priceCheck.reportError(state.value?.errorEntryId || '')
    if (!response?.success) {
      reportErrorFailure.value = response?.error?.message || response?.error || '错误上报失败，请稍后重试'
      return
    }
    localReportedFeedbackId.value = String(response.data?.feedbackId || '已提交')
  } catch (error) {
    reportErrorFailure.value = error?.message || '错误上报失败，请检查网络后重试'
  } finally {
    reportingError.value = false
  }
}

watch(() => state.value?.options, (options) => {
  if (options) Object.assign(queryOptions, options)
}, { immediate: true })

function setNumericField(target, key, value) {
  target[key] = value == null ? undefined : value
}

async function applySnapshot(snapshot, presentation = null, { fromLoad = false, force = false } = {}) {
  if (props.previewMode || isUnmounted) return false
  const snapshotVersion = Number(presentation?.version)
  const displayGeneration = Number(presentation?.generation)
  const isExplicitReset = presentation?.reset === true || (snapshot?.status === 'idle' && presentation?.generation === null)
  const isForcedActiveSync = force === true && Boolean(snapshot && snapshot.status && snapshot.status !== 'idle')

  // 防止冷启动首次 load() 异步回包晚于实时 onOverlayState 推送时用旧快照覆盖新状态。
  if (!isForcedActiveSync) {
    if (Number.isSafeInteger(snapshotVersion) && snapshotVersion > 0) {
      if (snapshotVersion < latestSnapshotVersion) return false
    } else if (fromLoad && receivedOverlayPush && state.value && state.value.status !== 'idle') {
      return false
    }

    if (
      !isExplicitReset
      && Number.isSafeInteger(displayGeneration)
      && Number.isSafeInteger(activeDisplayGeneration)
      && displayGeneration < activeDisplayGeneration
    ) {
      return false
    }
  }

  // 非显式关闭停泊帧（reset）不得将可见活动会话覆写成 idle 导致主体变空。
  if (snapshot?.status === 'idle' && !isExplicitReset && state.value && state.value.status !== 'idle') {
    return false
  }

  if (Number.isSafeInteger(snapshotVersion) && (isForcedActiveSync || snapshotVersion > latestSnapshotVersion)) {
    latestSnapshotVersion = snapshotVersion
  }
  if (Number.isSafeInteger(displayGeneration) && displayGeneration !== activeDisplayGeneration) {
    distributionController.reset()
  }
  const sideWingSessionId = Number(presentation?.sideWingSessionId)
  if (
    Number.isSafeInteger(sideWingSessionId)
    && sideWingSessionId > 0
    && sideWingSessionId !== activeSideWingSessionId.value
  ) {
    // 仅在主进程开启新一轮定位会话（新快捷键捕获/关闭重开）时复位侧翼状态，
    // 同会话内的状态流转（loading -> ready）与重新搜索绝不重置用户当前展开/收起状态。
    activeSideWingSessionId.value = sideWingSessionId
    lastSourceSignature = ''
    sideWingExpanded.value = false
  }
  snapshotMutationSeq += 1
  state.value = normalizeSnapshotStateFilters(snapshot)
  if (!snapshot || snapshot.status === 'idle') {
    // 递增 renderGeneration 作废仍在等待 nextTick/rAF 的旧帧回执，并清空上一轮展示代数避免阻塞新会话。
    renderGeneration += 1
    if (isExplicitReset) {
      activeDisplayGeneration = null
    }
    expandedListingIds.value = new Set()
    clearHoverPreviewImmediately()
    lastSourceSignature = ''
    sideWingExpanded.value = false
    scheduleVisibleIdleSelfHeal()
    return true
  }
  resetVisibleIdleFallback()
  if (!Number.isSafeInteger(displayGeneration)) {
    if (fromLoad) electronApi.priceCheck.rendered(null)
    return true
  }
  const isNewDisplayGeneration = displayGeneration !== activeDisplayGeneration
  if (displayGeneration !== activeDisplayGeneration) {
    activeDisplayGeneration = displayGeneration
    stateFiltersCollapsed.value = false
  }
  if (
    isNewDisplayGeneration
    && snapshot?.localPrice?.autoSkippedOfficialQuery
    && !(snapshot?.model?.stats?.length)
    && !(snapshot?.model?.properties?.length)
  ) {
    stateFiltersCollapsed.value = true
  }
  const renderId = ++renderGeneration
  await nextTick()
  await new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(fallbackTimer)
      resolve()
    }
    // 隐藏窗口下 Chromium 可能挂起 requestAnimationFrame；不可见时直接 0ms 宏任务回执，
    // 可见时优先下一帧且 16ms 兜底，彻底消除隐藏态 rAF 死锁与 1500ms 看门狗误杀重建。
    const hidden = typeof document !== 'undefined' && document.hidden
    const fallbackTimer = setTimeout(finish, hidden ? 0 : 16)
    if (!hidden && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(finish)
    }
  })
  if (!isUnmounted && renderId === renderGeneration) electronApi.priceCheck.rendered(displayGeneration)
  return true
}

async function load() {
  if (props.previewMode || isUnmounted) return
  const startSeq = snapshotMutationSeq
  try {
    const response = await electronApi.priceCheck.getOverlayState()
    if (isUnmounted) return
    if (response?.success && response.data && response.data.status !== 'idle') {
      if (snapshotMutationSeq === startSeq || !isIdleOverlayState()) {
        const applied = await applySnapshot(response.data, response.presentation, { fromLoad: true })
        if (
          !applied
          && !isUnmounted
          && !isDocumentHidden()
          && snapshotMutationSeq === startSeq
          && isIdleOverlayState()
        ) {
          await applySnapshot(response.data, response.presentation, { fromLoad: true, force: true })
        }
      }
      if (!isUnmounted && isIdleOverlayState()) {
        electronApi.priceCheck.rendered(null)
        scheduleVisibleIdleSelfHeal()
      }
    } else {
      electronApi.priceCheck.rendered(null)
      scheduleVisibleIdleSelfHeal()
    }
  } catch (error) {
    if (isUnmounted) return
    actionError.value = error?.message || '读取查价浮窗状态失败'
    electronApi.priceCheck.rendered(null)
    scheduleVisibleIdleSelfHeal()
  }
}
async function rerun() {
  if (props.previewMode) return
  if (!state.value?.model || !state.value?.league) return
  busy.value = true
  actionError.value = ''
  try {
    const response = await electronApi.priceCheck.rerun({
      league: state.value.league,
      model: state.value.model,
      options: { ...queryOptions }
    })
    if (response?.success === false) {
      actionError.value = response?.error?.message || '重新查询失败'
    }
  } catch (error) {
    actionError.value = error?.message || '重新查询失败'
  } finally { busy.value = false }
}
async function loadMore() {
  if (props.previewMode) return
  busy.value = true
  actionError.value = ''
  try {
    const response = await electronApi.priceCheck.loadMore()
    if (response?.success === false) {
      actionError.value = response?.error?.message || '加载更多挂单失败'
    }
  } catch (error) {
    actionError.value = error?.message || '加载更多挂单失败'
  } finally { busy.value = false }
}
async function retryCatalog() {
  if (props.previewMode) return
  busy.value = true
  actionError.value = ''
  try {
    const response = await electronApi.priceCheck.retryCatalog()
    if (response?.success && state.value) state.value.catalog = response.data
    else if (response?.success === false) {
      actionError.value = response?.error?.message || '重试加载交易目录失败'
    }
  } catch (error) {
    actionError.value = error?.message || '重试加载交易目录失败'
  } finally { busy.value = false }
}
const canLoadMoreDistribution = computed(() => shouldShowManualDistributionLoad({
  snapshot: state.value,
  autoLoadDistribution: queryOptions.autoLoadDistribution,
  loading: distributionLoading.value
}))
function maybeAutoLoadDistribution() {
  return distributionController.maybeAutoLoad({
    previewMode: props.previewMode,
    resultView: resultView.value,
    autoLoadDistribution: queryOptions.autoLoadDistribution,
    snapshot: state.value
  })
}
function showDistribution() {
  resultView.value = 'distribution'
  return maybeAutoLoadDistribution()
}
function loadDistributionManually() {
  if (props.previewMode) return
  return distributionController.loadManually(state.value)
}
const distributionController = createDistributionLoadController({
  loadDistribution: () => electronApi.priceCheck.loadDistribution(),
  onLoadingChange: (loading) => { distributionLoading.value = loading }
})
watch(
  () => [
    resultView.value,
    queryOptions.autoLoadDistribution,
    state.value?.status,
    state.value?.result?.queryId,
    state.value?.result?.distribution?.complete,
    Boolean(state.value?.rateLimit)
  ],
  () => { void maybeAutoLoadDistribution() },
  { immediate: true }
)
async function resolveIdentity(candidateKey) {
  if (props.previewMode) return
  busy.value = true
  try { await electronApi.priceCheck.resolveIdentity(candidateKey) } finally { busy.value = false }
}
async function selectStatCandidate(unknown, candidate) {
  if (props.previewMode) return
  busy.value = true
  try { await electronApi.priceCheck.resolveStatCandidate(unknown.key, candidate.id) } finally { busy.value = false }
}
function useCandidatePlaceholder(event) {
  const placeholder = 'price-check-image://snapshot/placeholder'
  if (event.currentTarget.src !== placeholder) event.currentTarget.src = placeholder
}
function close() {
  if (props.previewMode) return
  distributionController.reset()
  void electronApi.priceCheck.closeOverlay()
}
async function openOfficial() {
  if (props.previewMode || openingOfficial.value) return
  openingOfficial.value = true
  actionError.value = ''
  try {
    const response = await electronApi.priceCheck.openOfficial()
    if (!response?.success) actionError.value = response?.error?.message || '无法打开网页市集，请重试'
  } catch (error) {
    actionError.value = error?.message || '无法打开网页市集，请重试'
  } finally {
    openingOfficial.value = false
  }
}
const habitMenuRef = ref(null)
const habitMenu = reactive({
  visible: false,
  x: 0,
  y: 0,
  title: '',
  items: []
})
const currentHabitScope = computed(() => {
  const model = state.value?.model
  if (!model) return null
  return model.habitScope || resolveHabitScope(model)
})
const habitEditable = computed(() => queryOptions.initialSelection === 'auto' && Boolean(currentHabitScope.value?.key))
const identityTooltip = computed(() => formatIdentityTooltip(
  canToggleName.value,
  state.value?.model?.identityAutoSelection,
  { isBaseType: isBaseTypeIdentityToggle.value }
))

function closeHabitMenu() {
  habitMenu.visible = false
  habitMenu.items = []
}

function handleKeydown(event) {
  if (event.key !== 'Escape') return
  if (habitMenu.visible) {
    event.preventDefault()
    closeHabitMenu()
    return
  }
  if (expandedListingIds.value.size > 0 || hoveredPreview.visible) {
    event.preventDefault()
    expandedListingIds.value = new Set()
    clearHoverPreviewImmediately()
    return
  }
  if (props.previewMode) return
  const active = typeof document !== 'undefined' ? document.activeElement : null
  const tag = active?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || active?.isContentEditable) {
    active.blur()
    return
  }
  event.preventDefault()
  close()
}

function handleGlobalPointerDown(event) {
  if (!habitMenu.visible) return
  if (habitMenuRef.value && habitMenuRef.value.contains(event.target)) return
  closeHabitMenu()
}

function resolveItemPinMode(autoSelection) {
  if (!autoSelection) return null
  if (autoSelection.itemPinMode === HABIT_PIN_MODES.ALWAYS || autoSelection.itemPinMode === HABIT_PIN_MODES.NEVER) {
    return autoSelection.itemPinMode
  }
  if (autoSelection.pinScope === 'item' && (autoSelection.pinMode === HABIT_PIN_MODES.ALWAYS || autoSelection.pinMode === HABIT_PIN_MODES.NEVER)) {
    return autoSelection.pinMode
  }
  return null
}

function isSolidPin(autoSelection) {
  return resolveItemPinMode(autoSelection) === HABIT_PIN_MODES.ALWAYS
}

function isNeverPin(autoSelection) {
  const mode = resolveItemPinMode(autoSelection)
  if (mode === HABIT_PIN_MODES.NEVER) return true
  return autoSelection?.pinScope === 'statType' && autoSelection?.pinMode === HABIT_PIN_MODES.NEVER
}

function showLearnedBadge(autoSelection) {
  return autoSelection?.source === HABIT_SOURCES.LEARNED
}

function habitRowClasses(autoSelection) {
  if (!autoSelection) return {}
  return {
    'habit-source-pinned': autoSelection.source === HABIT_SOURCES.PINNED,
    'habit-source-learned': autoSelection.source === HABIT_SOURCES.LEARNED,
    'habit-pin-never': autoSelection.source === HABIT_SOURCES.PINNED && autoSelection.pinMode === HABIT_PIN_MODES.NEVER
  }
}

function habitPinButtonClasses(autoSelection) {
  const itemMode = resolveItemPinMode(autoSelection)
  const typePinned = !itemMode && autoSelection?.pinScope === 'statType' && Boolean(autoSelection?.pinMode)
  const learned = autoSelection?.source === HABIT_SOURCES.LEARNED
  return {
    'is-visible': Boolean(itemMode || typePinned || learned),
    'is-pinned-always': itemMode === HABIT_PIN_MODES.ALWAYS,
    'is-pinned-never': itemMode === HABIT_PIN_MODES.NEVER || (typePinned && autoSelection?.pinMode === HABIT_PIN_MODES.NEVER),
    'is-type-pinned': typePinned,
    'is-learned': learned
  }
}

function pinButtonTitle(autoSelection) {
  return formatPinButtonTitle(autoSelection)
}

function stateFilterMeta(stateKey) {
  return state.value?.model?.stateFiltersAutoSelection?.[stateKey] || null
}

function stateFilterHabitClasses(stateKey) {
  const meta = stateFilterMeta(stateKey)
  return {
    'state-habit-pinned': meta?.source === HABIT_SOURCES.PINNED,
    'state-habit-learned': meta?.source === HABIT_SOURCES.LEARNED
  }
}

function stateFilterTooltip(definition) {
  return formatStateFilterTooltip(gameText(definition.label), stateFilterMeta(definition.key))
}

function buildIdentityHabitTarget() {
  const identity = state.value?.model?.identity
  return {
    kind: 'identity',
    key: 'nameEnabled',
    label: '保留具体底材名称',
    autoSelection: state.value?.model?.identityAutoSelection || null,
    entry: identity
  }
}

function buildPropertyHabitTarget(property) {
  const isMapReward = mapRewardIds.has(property.id)
  const statTypeKey = isMapReward ? (property.autoSelection?.statTypeKey || resolveStatTypeHabitKey(property)) : ''
  return {
    kind: isMapReward ? 'stat' : 'property',
    key: isMapReward ? (property.autoSelection?.habitKey || resolveStatHabitKey(property)) : property.id,
    label: isMapReward ? (normalizeStatDisplayLabel(property) || gameText(property.label)) : (property.label || property.id),
    statTypeKey,
    autoSelection: property.autoSelection || null,
    entry: property
  }
}

function buildStatHabitTarget(stat) {
  const habitKey = stat.autoSelection?.habitKey || resolveStatHabitKey(stat)
  const statTypeKey = stat.autoSelection?.statTypeKey ?? resolveStatTypeHabitKey(stat)
  return {
    kind: 'stat',
    key: habitKey,
    label: normalizeStatDisplayLabel(stat) || gameText(stat.label || stat.text),
    statTypeKey,
    autoSelection: stat.autoSelection || null,
    entry: stat
  }
}

function buildStateHabitTarget(definition) {
  const factVal = Boolean(state.value?.model?.facts?.[definition.key])
  const habitKey = makeStateHabitKey(definition.key, factVal)
  return {
    kind: 'state',
    stateKey: definition.key,
    key: habitKey,
    label: formatStateHabitLabel(habitKey),
    currentValue: state.value?.model?.stateFilters?.[definition.key] || 'any',
    meta: stateFilterMeta(definition.key)
  }
}

function buildRarityHabitTarget() {
  const habitKey = makeRarityHabitKey(state.value?.model?.item?.rarity)
  return {
    kind: 'rarity',
    key: habitKey,
    label: formatRarityHabitLabel(habitKey),
    currentValue: state.value?.model?.rarityFilter || 'any',
    meta: rarityFilterMeta.value
  }
}

function applyPreviewPinUpdate(target, mode, value = null) {
  if (target.kind === 'rarity') {
    const prev = state.value.model.rarityFilterAutoSelection || { systemValue: 'any', habitKey: target.key }
    if (!mode) {
      state.value.model.rarityFilterAutoSelection = { ...prev, value: prev.systemValue, source: HABIT_SOURCES.SYSTEM, pinMode: null, reason: '系统默认稀有度过滤' }
      state.value.model.rarityFilter = prev.systemValue
    } else {
      state.value.model.rarityFilterAutoSelection = { ...prev, value, source: HABIT_SOURCES.PINNED, pinMode: HABIT_PIN_MODES.VALUE, reason: `已固定：${formatRarityValueLabel(value)}` }
      state.value.model.rarityFilter = value
    }
    return
  }
  if (target.kind === 'state') {
    const metaMap = state.value.model.stateFiltersAutoSelection ||= {}
    const prev = metaMap[target.stateKey] || { systemValue: 'any', habitKey: target.key }
    if (!mode) {
      metaMap[target.stateKey] = { ...prev, value: prev.systemValue, source: HABIT_SOURCES.SYSTEM, pinMode: null, reason: '系统默认状态过滤' }
      state.value.model.stateFilters[target.stateKey] = prev.systemValue
    } else {
      metaMap[target.stateKey] = { ...prev, value, source: HABIT_SOURCES.PINNED, pinMode: HABIT_PIN_MODES.VALUE, reason: `已固定：${formatStateValueLabel(value)}` }
      state.value.model.stateFilters[target.stateKey] = value
    }
    return
  }
  if (target.kind === 'statType') {
    for (const stat of state.value?.model?.stats || []) {
      const sType = stat.autoSelection?.statTypeKey ?? resolveStatTypeHabitKey(stat)
      if (sType !== target.key) continue
      const itemPin = resolveItemPinMode(stat.autoSelection)
      if (itemPin) continue
      const base = stat.autoSelection || { systemEnabled: Boolean(stat.enabled) }
      if (!mode) {
        stat.enabled = Boolean(base.systemEnabled)
        stat.autoSelection = { ...base, enabled: stat.enabled, source: HABIT_SOURCES.SYSTEM, pinMode: null, pinScope: null, statTypePinMode: null, reason: '系统默认' }
      } else {
        stat.enabled = mode === HABIT_PIN_MODES.ALWAYS
        stat.autoSelection = { ...base, enabled: stat.enabled, source: HABIT_SOURCES.PINNED, pinMode: mode, pinScope: 'statType', statTypePinMode: mode, reason: `按类型固定（${formatStatTypeHabitLabel(target.key)}）：${stat.enabled ? '总是勾选' : '总是不选'}` }
      }
    }
    return
  }
  const entry = target.entry
  if (!entry) return
  if (target.kind === 'identity') {
    const base = state.value.model.identityAutoSelection || { systemEnabled: Boolean(entry.nameEnabled) }
    const nextEnabled = mode ? mode === HABIT_PIN_MODES.ALWAYS : Boolean(base.systemEnabled)
    entry.nameEnabled = nextEnabled
    state.value.model.identityAutoSelection = {
      ...base,
      enabled: nextEnabled,
      source: mode ? HABIT_SOURCES.PINNED : HABIT_SOURCES.SYSTEM,
      pinMode: mode || null,
      pinScope: mode ? 'item' : null,
      itemPinMode: mode || null,
      reason: mode ? (mode === HABIT_PIN_MODES.ALWAYS ? '已固定：总是勾选' : '已固定：总是不选') : '系统默认'
    }
    return
  }
  const base = entry.autoSelection || { systemEnabled: Boolean(entry.enabled) }
  const nextEnabled = mode ? mode === HABIT_PIN_MODES.ALWAYS : Boolean(base.systemEnabled)
  entry.enabled = nextEnabled
  entry.autoSelection = {
    ...base,
    enabled: nextEnabled,
    source: mode ? HABIT_SOURCES.PINNED : HABIT_SOURCES.SYSTEM,
    pinMode: mode || null,
    pinScope: mode ? 'item' : null,
    itemPinMode: mode || null,
    reason: mode ? (mode === HABIT_PIN_MODES.ALWAYS ? '已固定：总是勾选' : '已固定：总是不选') : '系统默认'
  }
}

async function submitHabitPin(target, mode, value = null) {
  const scope = currentHabitScope.value
  if (!scope?.key || !target?.key) return
  if (props.previewMode) {
    applyPreviewPinUpdate(target, mode, value)
    return
  }
  try {
    const response = await electronApi.priceCheck.setHabitPin({
      scopeKey: scope.key,
      scopeLabel: scope.label,
      kind: target.kind,
      key: target.key,
      mode: mode || null,
      value,
      label: target.label
    })
    if (response?.success === false) {
      actionError.value = response.error?.message || '保存查价习惯失败'
    }
  } catch (error) {
    actionError.value = error?.message || '保存查价习惯失败'
  }
}

async function submitRemoveLearnedHabit(target) {
  const scope = currentHabitScope.value
  if (!scope?.key || !target?.key) return
  if (props.previewMode) {
    applyPreviewPinUpdate(target, null)
    return
  }
  try {
    await electronApi.priceCheck.removeHabit({
      scopeKey: scope.key,
      bucket: 'learned',
      kind: target.kind,
      key: target.key
    })
  } catch (error) {
    actionError.value = error?.message || '清除习惯记录失败'
  }
}

function cycleHabitPin(target) {
  if (!habitEditable.value || !target?.key) return
  const current = resolveItemPinMode(target.autoSelection)
  void submitHabitPin(target, nextPinMode(current))
}

async function openHabitMenu(event, target) {
  if (!habitEditable.value || !target?.key) return
  const items = []
  if (target.kind === 'rarity') {
    const pinnedVal = target.meta?.source === HABIT_SOURCES.PINNED ? target.meta.value : null
    for (const option of rarityOptions) {
      items.push({
        id: `rarity:${option.value}`,
        label: `固定为「${option.value === 'any' ? '任意' : gameText(option.label)}」`,
        active: pinnedVal === option.value,
        action: () => submitHabitPin(target, HABIT_PIN_MODES.VALUE, option.value)
      })
    }
    if (pinnedVal) {
      items.push({ divider: true })
      items.push({
        id: 'rarity:clear',
        label: '取消固定',
        action: () => submitHabitPin(target, null)
      })
    }
    if (target.meta?.source === HABIT_SOURCES.LEARNED) {
      items.push({ divider: true })
      items.push({
        id: 'rarity:forget',
        label: '遗忘此稀有度学习记录',
        danger: true,
        action: () => submitRemoveLearnedHabit(target)
      })
    }
  } else if (target.kind === 'state') {
    const pinnedVal = target.meta?.source === HABIT_SOURCES.PINNED ? target.meta.value : null
    for (const val of ['any', 'true', 'false']) {
      items.push({
        id: `state:${val}`,
        label: `固定为「${formatStateValueLabel(val)}」`,
        active: pinnedVal === val,
        action: () => submitHabitPin(target, HABIT_PIN_MODES.VALUE, val)
      })
    }
    if (pinnedVal) {
      items.push({ divider: true })
      items.push({
        id: 'state:clear',
        label: '取消固定',
        action: () => submitHabitPin(target, null)
      })
    }
    if (target.meta?.source === HABIT_SOURCES.LEARNED) {
      items.push({ divider: true })
      items.push({
        id: 'state:forget',
        label: '遗忘此状态学习记录',
        danger: true,
        action: () => submitRemoveLearnedHabit(target)
      })
    }
  } else {
    const itemPin = resolveItemPinMode(target.autoSelection)
    const subject = target.kind === 'identity' ? '底材名称' : (target.kind === 'property' ? '此属性' : '此词缀')
    items.push({
      id: 'item:always',
      label: `固定${subject}：总是勾选`,
      active: itemPin === HABIT_PIN_MODES.ALWAYS,
      action: () => submitHabitPin(target, HABIT_PIN_MODES.ALWAYS)
    })
    items.push({
      id: 'item:never',
      label: `固定${subject}：总是不选`,
      active: itemPin === HABIT_PIN_MODES.NEVER,
      action: () => submitHabitPin(target, HABIT_PIN_MODES.NEVER)
    })
    if (itemPin) {
      items.push({
        id: 'item:clear',
        label: `取消${subject}固定`,
        action: () => submitHabitPin(target, null)
      })
    }
    if (target.autoSelection?.source === HABIT_SOURCES.LEARNED) {
      items.push({
        id: 'item:forget',
        label: `遗忘${subject}的学习记录`,
        danger: true,
        action: () => submitRemoveLearnedHabit(target)
      })
    }
    if (target.statTypeKey && AUTO_LEARNABLE_STAT_TYPES.has(target.statTypeKey)) {
      const typeLabel = formatStatTypeHabitLabel(target.statTypeKey)
      const typePin = target.autoSelection?.statTypePinMode || (target.autoSelection?.pinScope === 'statType' ? target.autoSelection?.pinMode : null)
      const typeTarget = { kind: 'statType', key: target.statTypeKey, label: typeLabel }
      items.push({ divider: true })
      items.push({
        id: 'type:always',
        label: `本类所有「${typeLabel}」：总是勾选`,
        active: typePin === HABIT_PIN_MODES.ALWAYS,
        action: () => submitHabitPin(typeTarget, HABIT_PIN_MODES.ALWAYS)
      })
      items.push({
        id: 'type:never',
        label: `本类所有「${typeLabel}」：总是不选`,
        active: typePin === HABIT_PIN_MODES.NEVER,
        action: () => submitHabitPin(typeTarget, HABIT_PIN_MODES.NEVER)
      })
      if (typePin) {
        items.push({
          id: 'type:clear',
          label: `取消「${typeLabel}」整类固定`,
          action: () => submitHabitPin(typeTarget, null)
        })
      }
    }
  }
  habitMenu.title = target.label
  habitMenu.items = items
  habitMenu.x = event.clientX
  habitMenu.y = event.clientY
  habitMenu.visible = true
  await nextTick()
  const el = habitMenuRef.value
  if (el && typeof window !== 'undefined') {
    const rect = el.getBoundingClientRect()
    habitMenu.x = Math.max(8, Math.min(event.clientX, window.innerWidth - rect.width - 8))
    habitMenu.y = Math.max(8, Math.min(event.clientY, window.innerHeight - rect.height - 8))
  }
}

function runHabitMenuAction(item) {
  closeHabitMenu()
  if (typeof item?.action === 'function') void item.action()
}
function toggleFilter(filter) { filter.enabled = !filter.enabled }
function propertyTooltip(property) { return formatPropertyTooltip(property, gameText) }
function statTooltip(stat) { return formatStatTooltip(stat, gameText) }
function restoreAutoStats() { restoreAutoSelectionForStats(statRows.value) }
function clearAllStats() { clearSelectionForStats(statRows.value) }
function clearAllMercenaryGroups() {
  for (const group of state.value?.model?.mercenarySkillGroups || []) {
    group.enabled = false
    for (const support of group.supports || []) support.enabled = false
  }
}
function toggleMercenaryGroup(group) { group.enabled = !group.enabled }
function toggleMercenarySupport(group, support) {
  support.enabled = !support.enabled
  if (support.enabled) group.enabled = true
}
function setNameFilterEnabled(enabled) {
  const identity = state.value?.model?.identity
  if (!identity || !toggleableIdentityName.value) return
  if (!canToggleName.value) {
    identity.nameEnabled = true
    return
  }
  identity.nameEnabled = enabled !== false
}
function typeLabel(type) {
  if (type === 'fractured') return gameText('Fractured')
  return gameText(PRICE_CHECK_STAT_TYPES[type]?.label || '其他')
}
function statTypeClass(type) { return `stat-source-${PRICE_CHECK_STAT_TYPES[type]?.token || 'unknown'}` }
function currencyLabel(currency, localized = '') {
  return gameText(localized || resolvePriceCurrencyDefaultLabel(currency) || currency)
}
const displayedListings = computed(() => {
  const failed = failedCurrencyIconSrcs.value
  return (state.value?.result?.listings || []).map((listing) => {
    const resolvedLabel = currencyLabel(listing.currency, listing.currencyLabel)
    return {
      listing,
      price: resolvePriceDisplay({
        amount: listing.amount,
        currency: listing.currency,
        currencyLabel: listing.currencyLabel,
        resolvedLabel,
        failedIconSrcs: failed
      })
    }
  })
})
const displayedDistributionGroups = computed(() => {
  const failed = failedCurrencyIconSrcs.value
  const rate = Number(state.value?.dcRate?.value)
  return (state.value?.result?.distribution?.groups || []).map((group) => {
    const resolvedLabel = currencyLabel(group.currency, group.currencyLabel)
    const price = resolvePriceDisplay({
      amount: group.amount,
      currency: group.currency,
      currencyLabel: group.currencyLabel,
      resolvedLabel,
      failedIconSrcs: failed
    })
    let divineEquivalent = null
    if (group.currency === 'chaos' && rate > 0) {
      const divineAmount = group.amount / rate
      if (divineAmount >= 0.1) {
        divineEquivalent = resolvePriceDisplay({
          amount: Number(divineAmount.toFixed(2)),
          currency: 'divine',
          currencyLabel: '',
          resolvedLabel: currencyLabel('divine'),
          failedIconSrcs: failed
        })
      }
    }
    const title = divineEquivalent ? `${price.title}（≈ ${divineEquivalent.title}）` : price.title
    return { group, price, divineEquivalent, title }
  })
})
function statusLabel(listing) {
  if (listing.instantBuyout) return '即时购买'
  if (listing.afk) return '暂离'
  return listing.online ? '在线' : '离线'
}
function handleWindowScroll(event) {
  if (event.target === hoverPreviewRef.value) return
  closeHabitMenu()
  clearHoverPreviewImmediately()
}

function relativeTime(value) {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '未知'
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000))
  if (seconds < 60) return '刚刚'
  if (seconds < 3600) return `${Math.floor(seconds / 60)}分前`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}时前`
  return `${Math.floor(seconds / 86400)}天前`
}
onMounted(() => {
  if (props.previewMode) return
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleKeydown)
    window.addEventListener('pointerdown', handleGlobalPointerDown)
    window.addEventListener('scroll', handleWindowScroll, true)
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleDocumentVisibilityChange)
  }
  removeListener = electronApi.priceCheck.onOverlayState((snapshot, presentation) => {
    receivedOverlayPush = true
    void applySnapshot(snapshot, presentation)
  })
  removeSettingsListener = electronApi.priceCheck.onSettingsChanged((snapshot) => {
    const revision = Number(snapshot?.settingsRevision) || 0
    if (revision < settingsRevision || !snapshot?.options) return
    settingsRevision = revision
    Object.assign(queryOptions, snapshot.options)
    if (state.value) {
      state.value.options = { ...snapshot.options }
      state.value.settingsRevision = revision
      if (snapshot.dcRate) state.value.dcRate = snapshot.dcRate
    }
  })
  removeSideWingStateListener = electronApi.priceCheck.onOverlaySideWingState?.((wingState) => {
    if (!wingState || typeof wingState !== 'object') return
    if (typeof wingState.expanded === 'boolean') {
      sideWingExpanded.value = Boolean(wingState.expanded && currentItemSource.value)
    }
    if (wingState.side === 'left' || wingState.side === 'right') {
      sideWingSide.value = wingState.side
    }
    if (typeof wingState.autoExpand === 'boolean') {
      autoExpandSourceWing.value = wingState.autoExpand
    }
  })
  void load()
})
onUnmounted(() => {
  isUnmounted = true
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleKeydown)
    window.removeEventListener('pointerdown', handleGlobalPointerDown)
    window.removeEventListener('scroll', handleWindowScroll, true)
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleDocumentVisibilityChange)
  }
  resetVisibleIdleFallback()
  clearHoverPreviewImmediately()
  distributionController.reset()
  removeListener?.()
  removeSettingsListener?.()
  removeSideWingStateListener?.()
})
</script>

<style scoped>
* { box-sizing: border-box; }
.overlay-frame { display: flex; align-items: stretch; width: 100%; height: 100vh; background: transparent; gap: 0; }
.overlay-frame.has-side-wing { gap: 8px; }
.overlay-frame.has-side-wing.wing-left { flex-direction: row-reverse; }
.overlay-frame.preview { height: 640px; min-height: 0; }
.overlay-side-wing { flex: 0 0 286px; align-self: flex-start; height: auto; max-height: 100%; }
.overlay-shell { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; height: 100vh; color: var(--text-primary); background: var(--app-bg); border: 1px solid var(--overlay-border); border-radius: var(--overlay-radius-md); overflow: hidden; font: var(--overlay-font-size)/1.3 var(--font-ui); animation: none; transition: none; }
.overlay-shell.preview { height: 640px; min-height: 0; }
.overlay-shell.preview .content { height: auto; }
.close-button { -webkit-app-region: no-drag; margin-left: 6px; padding: 0 5px; border: 0; background: transparent; font-size: calc(20px * var(--overlay-font-scale)); }
.content { flex: 1 1 auto; min-height: 0; overflow: auto; padding: var(--overlay-space-2); }
.panel { margin-bottom: var(--overlay-space-1); padding: var(--overlay-space-2); background: var(--surface-1); border: 1px solid var(--border-base); border-radius: var(--overlay-radius-md); }
.parsing-skeleton { display: flex; flex-direction: column; gap: 8px; padding: 12px 10px; }
.parsing-header { display: flex; flex-direction: column; gap: 3px; }
.parsing-title { color: color-mix(in srgb, var(--brand-color) 80%, white); font-size: var(--overlay-font-size-md); }
.parsing-subtitle { color: var(--text-secondary); font-size: var(--overlay-font-size-xs); }
.parsing-status { color: var(--text-regular); font-size: var(--overlay-font-size-xs); }
.parsing-bars { display: flex; flex-direction: column; gap: 6px; margin-top: 2px; }
.parsing-bar { height: 10px; border-radius: 3px; background: var(--surface-2); opacity: 0.72; }
.parsing-bar-lg { width: 88%; }
.parsing-bar-md { width: 68%; }
.parsing-bar-sm { width: 52%; }
.check-label { display: inline-flex; align-items: center; gap: 7px; color: var(--text-regular); }
.check-label input[type="checkbox"] { appearance: none; flex: none; width: 18px; height: 18px; margin: 0; border-radius: 50%; cursor: pointer; background: var(--unchecked) center / contain; }
.check-label input[type="checkbox"]:checked { background-image: var(--checked); }
.check-label input[type="checkbox"]:hover { filter: brightness(1.3); }
.check-label input[type="checkbox"]:focus-visible { outline: 2px solid var(--checkbox-focus-ring); outline-offset: 2px; }
.panel-heading { display: flex; width: 100%; min-height: 24px; align-items: center; justify-content: space-between; gap: 8px; padding: 2px 0; color: var(--text-primary); background: transparent; border: 0; border-radius: var(--overlay-radius-sm); text-align: left; }
.panel-heading:hover:not(:disabled) { color: var(--text-primary); background: var(--surface-hover); border-color: transparent; }
.panel-heading:focus-visible { outline: 2px solid var(--brand-color); outline-offset: 1px; }
.panel-heading-title { font-size: var(--overlay-font-size); font-weight: 700; }
.panel-toggle-icon { flex: 0 0 auto; margin-right: var(--overlay-space-1); transform: rotate(-90deg); transition: transform .15s ease; }
.panel-toggle-icon.expanded { transform: rotate(0deg); }
.state-filter-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(calc(132px * var(--overlay-font-scale)), 1fr)); gap: 5px 8px; }
.state-filter-grid label { display: grid; min-width: 0; overflow: hidden; grid-template-columns: minmax(0, 1fr) minmax(calc(62px * var(--overlay-font-scale)), 1fr); align-items: center; gap: var(--overlay-space-1); color: var(--text-regular); }
.state-filter-grid label > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.game-text-english .state-filter-grid { grid-template-columns: repeat(auto-fit, minmax(calc(162px * var(--overlay-font-scale)), 1fr)); }
.state-filter-grid :deep(.el-select),
.property-option,
.number { width: 100%; min-width: 0; }
:deep(.el-select__wrapper),
:deep(.el-input__wrapper) { min-height: var(--overlay-control-height); padding-top: 2px; padding-bottom: 2px; font-size: var(--overlay-font-size); }
.number :deep(.el-input__inner) { text-align: left; }
.number :deep(.el-input) { height: auto; min-height: calc(24px + (var(--overlay-font-scale) - 1) * 8px); }
.number :deep(.el-input__wrapper) { min-height: calc(22px + (var(--overlay-font-scale) - 1) * 8px); padding-top: 1px; padding-bottom: 1px; }
.identity { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.identity-main { display: flex; min-width: 0; flex: 1 1 auto; flex-direction: column; gap: 3px; }
.identity-name { appearance: none; display: flex; width: 100%; max-width: 100%; min-height: calc(28px + (var(--overlay-font-scale) - 1) * 8px); height: auto; align-items: center; gap: 7px; padding: 3px 8px; color: inherit; background: transparent; font: inherit; text-align: left; }
.identity-name.disabled { cursor: not-allowed; opacity: .72; }
.filter-row.identity-name.disabled:hover { background: color-mix(in srgb, var(--brand-color) 12%, var(--surface-1)); border-color: var(--brand-color); }
.identity-name small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.identity-static-name { padding: 3px 6px; }
.identity-meta { padding-left: 6px; font-size: var(--overlay-font-size-xs); }
.identity strong { color: color-mix(in srgb, var(--brand-color) 78%, white); font-size: var(--overlay-font-size-md); }
.identity span, small { color: var(--text-secondary); }
.identity-side { display: flex; min-width: 148px; max-width: 56%; flex: 0 1 auto; flex-direction: column; align-items: flex-end; gap: 4px; text-align: right; }
.source-pill { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; min-height: calc(23px + (var(--overlay-font-scale, 1) - 1) * 5px); padding: 2px 8px; border: 1px solid #8c6738; border-radius: 4px; background: linear-gradient(180deg, rgba(64, 46, 24, 0.88), rgba(36, 25, 13, 0.92)); color: #f6d89c; font-size: var(--overlay-font-size-xs); font-weight: 600; line-height: 1.2; cursor: pointer; text-align: left; }
.source-pill:hover { border-color: #c29250; background: linear-gradient(180deg, rgba(82, 58, 29, 0.92), rgba(48, 33, 17, 0.95)); color: #ffebc1; }
.source-pill.active { border-color: #d6a45c; box-shadow: 0 0 0 1px rgba(214, 164, 92, 0.32); color: #fff0cc; }
.source-pill.is-subtle { border-color: rgba(132, 114, 88, 0.56); background: linear-gradient(180deg, rgba(40, 34, 26, 0.84), rgba(24, 20, 15, 0.9)); color: #cab99b; font-weight: 500; }
.source-pill.is-subtle:hover { border-color: #9e825a; color: #e8d8ba; }
.source-pill.is-subtle .source-pill-dot { background: #a8916b; box-shadow: none; }
.source-pill-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: #e6b15c; box-shadow: 0 0 4px rgba(230, 177, 92, 0.72); }
.source-pill-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.source-pill-arrow { flex: none; color: #cfa25c; font-family: var(--font-numeric); font-size: 13px; line-height: 1; }
.dust-pill { display: inline-flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 4px 6px; padding: 3px 8px; border: 1px solid rgba(176, 138, 255, 0.45); border-radius: 5px; background: linear-gradient(180deg, rgba(114, 78, 184, 0.24), rgba(68, 46, 118, 0.2)); }
.dust-icon { flex: 0 0 auto; width: calc(17px * var(--overlay-font-scale, 1)); height: calc(17px * var(--overlay-font-scale, 1)); object-fit: contain; display: block; filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.72)); }
.dust-pill-value { color: #efe5ff; font-family: var(--font-numeric); font-size: var(--overlay-font-size); font-weight: 700; line-height: 1.2; }
.dust-pill-q20 { color: #b8a4e3; font-family: var(--font-numeric); font-size: var(--overlay-font-size-2xs); line-height: 1.2; }
.flags { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 5px; }
.flags span { padding: 2px 5px; color: #ffcc85; border: 1px solid #795a2d; border-radius: 4px; font-size: var(--overlay-font-size-2xs); }
h3 { position: sticky; top: 0; z-index: 1; margin: 0 0 var(--overlay-space-1); padding: 2px 0; font-size: var(--overlay-font-size); color: var(--text-primary); background: var(--surface-1); }
.section-heading { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: var(--overlay-space-1); background: var(--surface-1); }
.section-heading h3 { position: static; margin: 0; padding: 0; background: transparent; }
.section-actions { display: flex; align-items: center; gap: 4px; }
.mini-action { min-height: calc(20px + (var(--overlay-font-scale) - 1) * 6px); padding: 1px 6px; font-size: var(--overlay-font-size-2xs); color: var(--text-regular); background: var(--surface-2); border: 1px solid var(--border-base); border-radius: 3px; }
.filter-list { padding: 5px; }
.property-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; }
.filter-row { display: grid; gap: 5px; align-items: center; min-height: calc(30px * var(--overlay-font-scale)); height: auto; padding: 3px 5px; border: 1px solid transparent; border-radius: 4px; cursor: pointer; }
.filter-row:not(.unknown):hover { background: var(--surface-hover); border-color: var(--border-lighter); }
.filter-row.enabled { background: color-mix(in srgb, var(--brand-color) 14%, var(--surface-1)); border-color: var(--brand-color); }
.filter-row.enabled:hover { background: color-mix(in srgb, var(--brand-color) 19%, var(--surface-1)); border-color: color-mix(in srgb, var(--brand-color) 84%, white); }
.filter-row:focus-visible { outline: 1px solid var(--brand-color); outline-offset: -1px; }
.property-row { grid-template-columns: minmax(0, 1fr) minmax(50px, 4.2em) minmax(50px, 4.2em); background: var(--surface-2); border-color: var(--border-base); }
.property-row:has(.habit-pin-btn) { grid-template-columns: minmax(0, 1fr) minmax(48px, 4.1em) minmax(48px, 4.1em) 20px; gap: 4px; }
.property-row:has(.property-option) { grid-template-columns: minmax(0, 1fr) minmax(96px, 7.6em); }
.property-row:has(.property-option):has(.habit-pin-btn) { grid-template-columns: minmax(0, 1fr) minmax(88px, 6.8em) 20px; gap: 4px; }
.information-grid { display: flex; flex-wrap: wrap; gap: 6px 12px; color: var(--text-regular); }
.information-panel small { display: block; margin-top: 5px; font-size: var(--overlay-font-size-2xs); }
.mercenary-panel { padding: 5px; }
.mercenary-selected-count { color: var(--text-secondary); font-size: var(--overlay-font-size-xs); }
.mercenary-complexity-hint { margin: 2px 0 6px; padding: 5px 8px; border: 1px solid color-mix(in srgb, var(--warning-color) 42%, var(--border-base)); border-radius: var(--overlay-radius-sm); background: color-mix(in srgb, var(--warning-color) 10%, var(--surface-1)); color: color-mix(in srgb, var(--warning-color) 82%, white); font-size: var(--overlay-font-size-xs); line-height: 1.45; }
.mercenary-group { margin-top: 5px; padding: var(--overlay-space-2); border: 1px dashed var(--border-base); border-radius: var(--overlay-radius-sm); background: var(--surface-1); }
.mercenary-group:first-of-type { margin-top: 0; }
.mercenary-group.enabled { border-style: solid; border-color: #c98922; background: #332815; }
.mercenary-skill { display: flex; align-items: center; gap: 8px; min-height: calc(28px + (var(--overlay-font-scale) - 1) * 8px); padding: 2px 5px; border-radius: 4px; cursor: pointer; }
.mercenary-skill:hover { background: var(--surface-hover); }
.mercenary-group.enabled .mercenary-skill:hover { background: #44351c; }
.mercenary-skill:focus-visible { outline: 1px solid #f0a82f; }
.mercenary-skill strong { color: var(--text-primary); font-size: var(--overlay-font-size-md); }
.mercenary-group.enabled .mercenary-skill strong { color: #ffbd32; }
.mercenary-label { padding: 2px 5px; color: #cfb4f3; background: #4a2c68; border-radius: 3px; }
.mercenary-supports { display: flex; flex-wrap: wrap; gap: 5px; padding: 3px 5px 0 82px; }
.mercenary-support { padding: 3px 7px; color: var(--text-regular); background: var(--surface-2); border-color: var(--border-base); }
.mercenary-support.enabled { color: #f0e7ff; background: #49325e; border-color: #ba8de1; }
.mercenary-support small { margin-left: 3px; color: inherit; }
.mercenary-empty { display: block; padding: 2px 5px 0 82px; color: var(--text-secondary); }
.stat-row, .unknown { grid-template-columns: minmax(3em, auto) minmax(1.8em, auto) minmax(0, 1fr) repeat(2, minmax(52px, 4.3em)); }
.stat-row:has(.habit-pin-btn) { grid-template-columns: minmax(3em, auto) minmax(1.8em, auto) minmax(0, 1fr) repeat(2, minmax(52px, 4.3em)) 22px; }
.stat-spacer { display: block; }
.identity-name-row { display: flex; align-items: center; gap: 4px; width: 100%; }
.identity-name-row:hover .habit-pin-btn,
.identity-name-row:focus-within .habit-pin-btn { opacity: 1; }
.identity-pin-btn { flex: 0 0 auto; }
.state-filter-label { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
.state-filter-label-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.state-habit-dot { flex: 0 0 auto; width: 6px; height: 6px; border-radius: 50%; }
.state-habit-dot.pinned { background: var(--brand-color); }
.state-habit-dot.learned { background: var(--success-color); }
.habit-pin-btn { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; min-height: 20px; padding: 0; border: 1px solid transparent; border-radius: 3px; background: transparent; color: var(--text-secondary); opacity: 0; transition: opacity .12s ease, color .12s ease, background-color .12s ease, border-color .12s ease; }
.filter-row:hover .habit-pin-btn,
.filter-row:focus-within .habit-pin-btn,
.habit-pin-btn.is-visible { opacity: 1; }
.habit-pin-btn:hover { color: var(--text-primary); background: var(--surface-2); border-color: var(--border-base); }
.habit-pin-btn.is-pinned-always { color: var(--brand-color); }
.habit-pin-btn.is-pinned-never { color: color-mix(in srgb, var(--danger-color) 85%, white); }
.habit-pin-btn.is-type-pinned { color: color-mix(in srgb, var(--brand-color) 72%, var(--text-secondary)); }
.habit-pin-btn.is-learned { color: var(--success-color); }
.habit-pin-icon { width: 13px; height: 13px; display: block; }
.habit-pin-btn.is-learned .habit-pin-icon { display: none; }
.filter-row:hover .habit-pin-btn.is-learned .habit-pin-icon,
.habit-pin-btn.is-learned:focus-visible .habit-pin-icon { display: block; }
.filter-row:hover .habit-pin-btn.is-learned .habit-learned-badge,
.habit-pin-btn.is-learned:focus-visible .habit-learned-badge { display: none; }
.habit-learned-badge { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; font-size: 9px; font-weight: 700; line-height: 1; color: var(--success-color); background: color-mix(in srgb, var(--success-color) 16%, var(--surface-1)); border: 1px solid color-mix(in srgb, var(--success-color) 50%, var(--border-base)); border-radius: 3px; }
.filter-row.habit-pin-never { opacity: 0.72; }
.habit-context-menu { position: fixed; z-index: 9999; min-width: 196px; max-width: 280px; padding: 4px; background: var(--surface-1); border: 1px solid var(--border-base); border-radius: var(--overlay-radius-md); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.48); }
.habit-menu-header { display: flex; flex-direction: column; gap: 2px; padding: 5px 8px 6px; border-bottom: 1px solid var(--border-base); margin-bottom: 4px; }
.habit-menu-header strong { color: var(--text-primary); font-size: var(--overlay-font-size-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.habit-menu-header small { color: var(--text-secondary); font-size: var(--overlay-font-size-2xs); }
.habit-menu-divider { height: 1px; margin: 4px 2px; background: var(--border-base); }
.habit-menu-item { display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; min-height: calc(26px + (var(--overlay-font-scale) - 1) * 8px); padding: 4px 8px; border: 0; border-radius: 3px; background: transparent; color: var(--text-regular); font-size: var(--overlay-font-size-xs); text-align: left; }
.habit-menu-item:hover { background: var(--surface-hover); color: var(--text-primary); }
.habit-menu-item.active { color: var(--brand-color); font-weight: 700; }
.habit-menu-item.danger { color: color-mix(in srgb, var(--danger-color) 85%, white); }
.habit-menu-check { flex: 0 0 auto; font-size: var(--overlay-font-size-xs); }
.stat-source { display: inline-flex; justify-content: center; padding: 3px 4px; border: 1px solid currentColor; border-radius: 3px; font-size: var(--overlay-font-size-2xs); font-weight: 700; white-space: nowrap; }
.stat-source-pseudo { color: #d9a5ff; background: #342444; }
.stat-source-explicit { color: #85bcf4; background: #1d3145; }
.stat-source-implicit { color: #e5c66f; background: #3c3218; }
.stat-source-enchant { color: #74d7d0; background: #173a38; }
.stat-source-fractured { color: #f4b55f; background: #432d16; }
.stat-source-crafted { color: #9bcf73; background: #243a19; }
.stat-source-veiled { color: #c3a4e8; background: #302342; }
.stat-source-scourge { color: #dc7f9d; background: #421d2b; }
.stat-source-imbued { color: #6ed0ef; background: #183847; }
.stat-source-delve { color: #f0c765; background: #403617; }
.stat-source-sanctum { color: #e8dfad; background: #3c3825; }
.stat-source-mercenary { color: #dcad78; background: #402e20; }
.stat-source-crucible { color: #f08355; background: #482619; }
.stat-source-ultimatum { color: #d38bdf; background: #3b2141; }
.stat-source-unknown { color: var(--text-secondary); background: var(--surface-2); }
.tier { display: inline-flex; justify-content: center; padding: 2px 3px; color: var(--text-secondary); border: 1px solid var(--border-base); border-radius: 3px; font-family: var(--font-numeric); font-size: var(--overlay-font-size-2xs); white-space: nowrap; }
.tier.known { color: var(--success-color); border-color: color-mix(in srgb, var(--success-color) 72%, var(--border-base)); }
.filter-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: var(--overlay-line-height); }
.filter-name small { margin-left: 6px; font-size: var(--overlay-font-size-2xs); }
.unknown { opacity: .65; cursor: default; }
.unknown-block { padding-bottom: 3px; border-bottom: 1px solid var(--border-base); }
.stat-candidates { display: flex; flex-wrap: wrap; gap: 4px; padding: 2px 5px 5px 90px; }
.stat-candidates button { padding: 3px 6px; color: color-mix(in srgb, var(--brand-color) 78%, white); font-size: var(--overlay-font-size-2xs); text-align: left; }
.action-row { position: sticky; bottom: 0; z-index: 2; display: flex; justify-content: center; gap: var(--overlay-space-2); padding: var(--overlay-space-2) 0; background: color-mix(in srgb, var(--app-bg) 94%, transparent); }
button { min-height: var(--overlay-control-height); color: var(--text-primary); background: var(--surface-2); border: 1px solid var(--border-base); border-radius: var(--overlay-radius-sm); padding: var(--overlay-space-1) var(--overlay-space-3); cursor: pointer; font-size: var(--overlay-font-size); }
button:hover:not(:disabled) { background: var(--surface-hover); border-color: color-mix(in srgb, var(--brand-color) 55%, var(--border-base)); }
button:focus-visible { outline: 2px solid var(--brand-color); outline-offset: 1px; }
button:disabled { opacity: .45; cursor: default; }
.identity-name.filter-row { background: transparent; border: 1px solid transparent; }
.identity-name.filter-row:not(.enabled):hover:not(:disabled) { background: var(--surface-hover); border-color: var(--border-lighter); }
.identity-name.filter-row.enabled { background: color-mix(in srgb, var(--brand-color) 14%, var(--surface-1)); border-color: var(--brand-color); }
.identity-name.filter-row.enabled:hover:not(:disabled) { background: color-mix(in srgb, var(--brand-color) 19%, var(--surface-1)); border-color: color-mix(in srgb, var(--brand-color) 84%, white); }
.identity-resolver p { margin: 4px 0 8px; color: var(--text-regular); }
.candidate { display: flex; align-items: center; gap: 9px; width: 100%; min-height: 56px; margin-top: 5px; text-align: left; }
.candidate img { flex: 0 0 48px; width: 48px; height: 48px; object-fit: contain; }
.candidate-label { display: flex; min-width: 0; flex-direction: column; gap: 3px; }
.candidate-title { display: flex; min-width: 0; align-items: center; gap: 6px; }
.candidate-title strong { overflow: hidden; color: #d7a95b; text-overflow: ellipsis; white-space: nowrap; }
.legacy-tag { flex: 0 0 auto; padding: 1px 5px; color: #c9a6ff; border: 1px solid #72539b; border-radius: 3px; font-size: var(--overlay-font-size-2xs); line-height: 1.4; }
.candidate-label small { margin: 0; }
.result-tabs { display: flex; gap: 5px; margin: 6px 0; }
.result-tabs button.active { color: var(--brand-on-color); background: var(--brand-color); border-color: var(--brand-color); }
.distribution-summary { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 4px; color: var(--text-regular); }
.distribution-load-btn { flex: 0 0 auto; color: color-mix(in srgb, var(--brand-color) 78%, white); border-color: color-mix(in srgb, var(--brand-color) 45%, var(--border-base)); }
.distribution-row { padding: 6px 4px; border-radius: 4px; }
.distribution-row:hover { background: var(--surface-hover); }
.distribution-row.highest { background: color-mix(in srgb, var(--success-color) 16%, var(--surface-1)); }
.distribution-label { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 8px; align-items: center; }
.distribution-price { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 2px 4px; min-width: 0; color: #ffd592; font-family: var(--font-numeric); }
.distribution-price-main, .distribution-equiv { display: inline-flex; align-items: center; gap: calc(3px * var(--overlay-font-scale, 1)); min-width: 0; }
.distribution-equiv { color: var(--text-regular); font-weight: 500; font-size: var(--overlay-font-size-xs); }
.distribution-label small { color: var(--brand-color); font-family: var(--font-numeric); }
.distribution-track { height: 6px; margin-top: 4px; overflow: hidden; background: var(--surface-2); border-radius: 3px; }
.distribution-track span { display: block; height: 100%; min-width: 2px; background: var(--brand-color); border-radius: inherit; }
.distribution-row.highest .distribution-track span { background: var(--success-color); }
.distribution-note { margin: 8px 4px 2px; color: var(--text-secondary); font-size: var(--overlay-font-size-2xs); }
.rate-limit-warning { margin: 0 4px; }
.affix-patch-hint { display: flex; align-items: flex-start; gap: 7px; padding: 7px 9px; border: 1px solid color-mix(in srgb, var(--warning-color) 48%, var(--border-base)); border-radius: var(--overlay-radius-sm); background: color-mix(in srgb, var(--warning-color) 11%, var(--surface-1)); color: var(--text-primary); font-size: var(--overlay-font-size-xs); line-height: 1.5; }
.affix-patch-hint-badge { flex: 0 0 auto; padding: 1px 6px; border-radius: 3px; border: 1px solid color-mix(in srgb, var(--warning-color) 55%, var(--border-base)); background: color-mix(in srgb, var(--warning-color) 18%, var(--surface-2)); color: var(--warning-color); font-size: var(--overlay-font-size-2xs); font-weight: 700; line-height: 1.4; }
.affix-patch-hint-body { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 3px; }
.affix-patch-hint-text { min-width: 0; flex: 1; color: var(--text-primary); overflow-wrap: anywhere; }
.builtin-localization-hint { display: inline-flex; flex-wrap: wrap; align-items: baseline; justify-content: center; gap: 4px 6px; color: var(--text-secondary); font-size: var(--overlay-font-size-2xs); line-height: 1.45; text-align: left; }
.builtin-localization-hint--inline { justify-content: flex-start; }
.builtin-localization-link { display: inline; padding: 0; margin: 0; min-height: auto; border: 0; background: transparent; color: color-mix(in srgb, var(--brand-color) 76%, var(--text-primary)); font-size: inherit; font-weight: 500; line-height: inherit; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
.builtin-localization-link:hover:not(:disabled) { color: var(--brand-color); background: transparent; border-color: transparent; }
.builtin-localization-link:disabled { opacity: 0.6; cursor: default; }
.result-heading { display: flex; justify-content: center; align-items: baseline; gap: 8px; padding: 5px; font-size: var(--overlay-font-size-lg); }
.listing-head, .listing { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, .58fr) minmax(0, 1.05fr) minmax(0, .83fr) minmax(0, 1.38fr) minmax(0, 1.13fr); gap: 4px; align-items: center; padding: 5px; }
.listing-head { color: var(--text-secondary); background: var(--app-bg); font-weight: 700; font-size: var(--overlay-font-size-xs); }
.listing-head > span:nth-child(2),
.listing-head > span:nth-child(3),
.listing-head > span:nth-child(4),
.listing-head > span:nth-child(6) { text-align: center; }
.listing-item { border-bottom: 1px solid var(--border-base); background: var(--surface-1); }
.listing { min-height: calc(34px * var(--overlay-font-scale)); transition: background-color .12s ease; }
.listing.has-preview { cursor: pointer; }
.listing.has-preview:hover,
.listing.is-hovered { background: var(--surface-hover); }
.listing.is-expanded { background: color-mix(in srgb, var(--brand-color) 12%, var(--surface-1)); }
.listing-price { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--font-numeric); font-size: var(--overlay-font-size-xs); }
.listing-ilvl { font-family: var(--font-numeric); font-size: var(--overlay-font-size-xs); text-align: center; }
.listing-status { font-size: var(--overlay-font-size-2xs); text-align: center; white-space: nowrap; }
.listing-time { font-size: var(--overlay-font-size-2xs); color: var(--text-secondary); text-align: center; white-space: nowrap; }
.listing .instant { color: var(--text-primary); background: var(--danger-color); border-radius: 4px; padding: 2px 4px; text-align: center; }
.seller { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--overlay-font-size-xs); }
.hideout-cell { display: flex; align-items: center; justify-content: center; }
.travel-btn.travelling { opacity: 0.72; }
.travel-unavailable { color: var(--text-secondary); font-family: var(--font-numeric); font-size: var(--overlay-font-size-xs); user-select: none; }
.listing-inline-drawer { padding: 0 6px 6px; }
.listing-hover-popover { position: fixed; z-index: 9990; pointer-events: none; overflow: auto; scrollbar-width: thin; scrollbar-color: #785736 #0c0c0c; }
.load-more { display: block; margin: 7px auto; }
.state-message { padding: 10px; text-align: center; color: color-mix(in srgb, var(--brand-color) 78%, white); }
.loading-progress-primary { line-height: 1.45; }
.loading-slow-hint { margin-top: 5px; color: var(--text-secondary); font-size: var(--overlay-font-size-xs); line-height: 1.45; }
.error-state-card { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 14px 14px 12px; border: 1px solid var(--border-base); border-radius: var(--overlay-radius-md); background: var(--surface-1); }
.error-state-head { display: inline-flex; align-items: center; justify-content: center; gap: 7px; max-width: 100%; }
.error-state-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--warning-color); flex-shrink: 0; }
.error-state-text { color: var(--text-primary); font-size: var(--overlay-font-size-md); font-weight: 600; line-height: 1.5; overflow-wrap: anywhere; text-align: left; }
.error-recovery-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px; }
.error-primary-btn { min-height: var(--overlay-control-height-large); padding: 4px 14px; border-radius: var(--overlay-radius-sm); border: 1px solid var(--brand-color); background: var(--brand-color); color: var(--brand-on-color); font-size: var(--overlay-font-size); font-weight: 600; }
.error-primary-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--brand-color) 86%, white); border-color: color-mix(in srgb, var(--brand-color) 86%, white); color: var(--brand-on-color); }
.error-secondary-btn { min-height: var(--overlay-control-height-large); padding: 4px 12px; font-size: var(--overlay-font-size); }
.error-clear-mercenary-btn { min-height: var(--overlay-control-height); padding: 3px 10px; font-size: var(--overlay-font-size-xs); }
.error-report-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px; }
.report-error-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: var(--overlay-control-height-large); padding: 5px 16px; border-radius: var(--overlay-radius-sm); border: 1px solid var(--brand-color); background: var(--brand-color); color: var(--brand-on-color); font-size: var(--overlay-font-size); font-weight: 700; box-shadow: 0 2px 10px color-mix(in srgb, var(--brand-color) 32%, transparent); transition: background-color .15s ease, border-color .15s ease, color .15s ease, transform .1s ease; }
.report-error-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--brand-color) 86%, white); border-color: color-mix(in srgb, var(--brand-color) 86%, white); color: var(--brand-on-color); }
.report-error-btn:active:not(:disabled) { transform: translateY(1px); }
.report-error-btn--subtle { min-height: var(--overlay-control-height); padding: 3px 12px; border-color: var(--border-base); background: var(--surface-2); color: var(--text-secondary); font-size: var(--overlay-font-size-xs); font-weight: 500; box-shadow: none; }
.report-error-btn--subtle:hover:not(:disabled) { background: var(--surface-hover); border-color: var(--control-hover-border); color: var(--text-primary); }
.report-error-btn.reported,
.report-error-btn.reported:disabled { opacity: 1; background: color-mix(in srgb, var(--success-color) 18%, var(--surface-1)); border-color: color-mix(in srgb, var(--success-color) 72%, var(--border-base)); color: var(--success-color); box-shadow: none; cursor: default; }
.report-error-icon { width: 14px; height: 14px; flex: 0 0 auto; }
.error-report-id { padding: 2px 8px; border: 1px solid color-mix(in srgb, var(--success-color) 45%, var(--border-base)); border-radius: 999px; background: color-mix(in srgb, var(--success-color) 12%, var(--surface-1)); color: var(--success-color); font-family: var(--font-numeric); font-size: var(--overlay-font-size-xs); }
.error-report-failure { color: color-mix(in srgb, var(--danger-color) 88%, white); font-size: var(--overlay-font-size-xs); line-height: 1.45; }
.error-feedback-hint { display: block; margin-top: 0; color: var(--text-secondary); font-size: var(--overlay-font-size-xs); line-height: 1.5; }
.error, .warning { color: color-mix(in srgb, var(--warning-color) 78%, white); padding: 5px 0; }
.state-message.error.error-state-card { padding: 14px 14px 12px; }
.catalog-warning { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.catalog-warning button { flex: 0 0 auto; padding: 3px 7px; }
.catalog-status { margin: 8px 0; padding: 1px 0; line-height: 1.4; color: var(--text-secondary); text-align: center; font-size: var(--overlay-font-size-2xs); text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9); }
.overlay-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 10px; margin-top: 6px; padding: 5px 8px; border: 1px solid var(--border-base); border-radius: var(--overlay-radius-sm); background: var(--overlay-hint-bg); color: var(--overlay-hint-text); font-size: var(--overlay-font-size-2xs); }
.footer-hints { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 3px; color: var(--overlay-hint-text); }
.overlay-kbd { display: inline-block; padding: 0 4px; border: 1px solid var(--overlay-kbd-border); border-radius: 3px; background: var(--overlay-kbd-bg); color: var(--text-primary); font-family: var(--font-numeric); font-size: var(--overlay-font-size-2xs); font-weight: 700; line-height: 1.45; }
.disclaimer { color: var(--text-secondary); font-size: var(--overlay-font-size-2xs); margin-left: auto; }
.overlay-shell {
  position: relative;
  --app-bg: #070809;
  --surface-1: #141311;
  --surface-2: #1c1916;
  --surface-hover: #392918;
  --border-base: #51402c;
  --border-lighter: #735833;
  --text-primary: #e4d6b9;
  --text-regular: #cbb990;
  --text-secondary: #a69885;
  --brand-color: #ecb665;
  --brand-on-color: #241607;
  --overlay-border: #846037;
  --overlay-radius-md: 0;
  --overlay-radius-sm: 1px;
  --unchecked: url('./art/empty.png');
  --checked: url('./art/check.png');
  container-type: inline-size;
}
.overlay-bottom-ornament {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: min(304px, calc(100cqi * 304 / 720));
  max-height: 48%;
  pointer-events: none;
  z-index: 0;
  background: url('./art/bottom-ornament.png') center bottom / 100% auto no-repeat;
  opacity: 0.85;
  -webkit-mask-image: linear-gradient(to top, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 0.92) 48%, rgba(0, 0, 0, 0.42) 78%, transparent 100%);
  mask-image: linear-gradient(to top, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 0.92) 48%, rgba(0, 0, 0, 0.42) 78%, transparent 100%);
}
.market-heading,
.content {
  position: relative;
  z-index: 1;
}
.market-heading {
  position: relative;
  flex: none;
  aspect-ratio: 1246 / 188;
  background: url('./art/market.png') center / 100% 100%;
  cursor: grab;
  -webkit-app-region: drag;
  user-select: none;
}
.market-heading:active { cursor: grabbing; }
.preview .market-heading { cursor: default; -webkit-app-region: no-drag; }
.market-heading strong {
  position: absolute;
  inset: 50% 35% 18% 36%;
  display: grid;
  place-items: center;
  color: #241607;
  text-shadow: 0 1px #ffdd8b;
  font-size: min(3.65cqi, calc(19px * var(--overlay-font-scale)));
  letter-spacing: .1em;
}
.market-heading .close-button {
  position: absolute;
  inset: 50% 2% 16% auto;
  width: 5.2%;
  min-height: 0;
  margin: 0;
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 50%;
  transition: box-shadow .12s ease, backdrop-filter .12s ease, background-color .12s ease;
}
.market-heading .close-button:hover:not(:disabled),
.market-heading .close-button:focus-visible:not(:disabled) {
  background: radial-gradient(circle, rgba(255, 224, 150, 0.24) 0%, rgba(255, 181, 65, 0.08) 64%, transparent 100%);
  border: 0;
  border-radius: 50%;
  box-shadow: 0 0 8px rgba(255, 194, 92, 0.42);
  backdrop-filter: brightness(1.25);
}
.market-heading .close-button:active:not(:disabled) {
  background: transparent;
  border: 0;
  border-radius: 50%;
  box-shadow: none;
  backdrop-filter: brightness(0.88);
}
.market-heading .close-button:disabled,
.market-heading .close-button:disabled:hover {
  background: transparent;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.content { scrollbar-width: thin; scrollbar-color: #785736 #0c0c0c; }
.panel, .results { border: 1px solid #594127; background: #10100f; }
.panel.identity { background: linear-gradient(110deg, #352417, #161413 64%); border: 3px double #836038; }
.identity strong { color: #ffe581; }
.identity-name:not(.enabled) strong { color: #aaa; }
.panel .panel-heading, .section-heading, .result-heading, .panel > h3 {
  background: url('./art/group.png') center / 100% 100%;
  padding: 3px 7px;
  min-height: 25px;
  color: #f5dfb7;
  border: 0;
  text-shadow: 1px 1px 1px black;
}
.panel .panel-heading:hover:not(:disabled),
.panel .panel-heading:focus-visible:not(:disabled) {
  background: url('./art/group.png') center / 100% 100%;
  border: 0;
  color: #fff3d6;
  filter: brightness(1.24);
}
.panel .panel-heading:active:not(:disabled) {
  background: url('./art/group.png') center / 100% 100%;
  border: 0;
  color: #f5dfb7;
  filter: brightness(0.92);
}
.panel h3, .panel-heading-title { color: #ffeaca; font-size: var(--overlay-font-size-md); }
.overlay-shell :deep(.el-select__wrapper), .overlay-shell :deep(.el-input__wrapper) {
  background: #040404;
  border-radius: 0;
  box-shadow: inset 0 0 0 1px #745731;
  min-height: 24px;
  padding: 1px 6px;
}
.overlay-shell :deep(.el-input__wrapper) { padding-inline: 7px; }
.overlay-shell :deep(.el-select__wrapper.is-focused), .overlay-shell :deep(.el-input__wrapper.is-focus) {
  box-shadow: inset 0 0 0 1px #ffdc84;
}
.overlay-shell :deep(.el-input__inner), .overlay-shell :deep(.el-select__selected-item) { color: #ebd3a7; }
.overlay-shell :deep(input::placeholder) { color: #918c88; }
.overlay-shell .number :deep(.el-input__wrapper) { padding-inline: 7px; }
.overlay-shell .number :deep(.el-input__inner) { font-variant-numeric: tabular-nums; }
.property-grid {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, calc(222px * var(--overlay-font-scale))), 1fr));
}
.overlay-shell .filter-row:is(.stat-row, .property-row, .identity-name) {
  position: relative;
  padding-left: 26px;
  border-radius: 0;
  background: url('./art/row.png') center / 100% 100%;
  border-color: #31291e;
  --row-text: #bababa;
}
.overlay-shell .filter-row:is(.stat-row, .property-row, .identity-name):not(.enabled):hover:not(:disabled):not(.disabled),
.overlay-shell .filter-row:is(.stat-row, .property-row, .identity-name):not(.enabled):focus-visible:not(:disabled):not(.disabled) {
  background:
    linear-gradient(90deg, rgba(132, 95, 48, 0.32), rgba(76, 56, 30, 0.22)),
    url('./art/row.png') center / 100% 100%;
  border-color: #7c5e36;
}
.overlay-shell .filter-row:is(.stat-row, .property-row, .identity-name).enabled {
  background:
    linear-gradient(90deg, rgba(102, 74, 34, 0.44), rgba(30, 29, 36, 0.34)),
    url('./art/row.png') center / 100% 100%;
  border-color: #735631;
  --row-text: #ffdc84;
}
.overlay-shell .filter-row:is(.stat-row, .property-row, .identity-name).enabled:hover:not(:disabled):not(.disabled),
.overlay-shell .filter-row:is(.stat-row, .property-row, .identity-name).enabled:focus-visible:not(:disabled):not(.disabled) {
  background:
    linear-gradient(90deg, rgba(146, 106, 48, 0.56), rgba(58, 46, 30, 0.4)),
    url('./art/row.png') center / 100% 100%;
  border-color: #a67f45;
}
.overlay-shell .filter-row:is(.stat-row, .property-row, .identity-name):active:not(:disabled):not(.disabled) {
  background:
    linear-gradient(90deg, rgba(12, 10, 8, 0.22), rgba(12, 10, 8, 0.22)),
    url('./art/row.png') center / 100% 100%;
}
.overlay-shell .filter-row:is(.stat-row, .property-row, .identity-name).enabled:active:not(:disabled):not(.disabled) {
  background:
    linear-gradient(90deg, rgba(78, 56, 26, 0.42), rgba(20, 19, 24, 0.36)),
    url('./art/row.png') center / 100% 100%;
}
.overlay-shell .filter-row:is(.stat-row, .property-row, .identity-name).disabled:hover {
  background: url('./art/row.png') center / 100% 100%;
  border-color: #31291e;
}
.overlay-shell .filter-row:is(.stat-row, .property-row, .identity-name).enabled.disabled:hover {
  background:
    linear-gradient(90deg, rgba(102, 74, 34, 0.44), rgba(30, 29, 36, 0.34)),
    url('./art/row.png') center / 100% 100%;
  border-color: #735631;
}
.filter-row:is(.stat-row, .property-row, .identity-name)::before {
  content: '';
  position: absolute;
  left: 4px;
  top: calc(50% - 9px);
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--unchecked) center / contain;
}
.filter-row.enabled::before { background-image: var(--checked); }
.filter-row:is(.stat-row, .property-row) :is(.filter-name, .stat-source, .tier, .filter-name small) {
  color: var(--row-text);
  background: none;
  border: none;
}
.stat-row .stat-source { font-size: var(--overlay-font-size); font-style: italic; white-space: normal; max-width: 5em; }
.stat-row .filter-name { font-size: calc(13px * var(--overlay-font-scale)); }
.overlay-shell .filter-row.unknown {
  position: relative;
  padding-left: 26px;
  border-radius: 0;
  background: rgba(18, 16, 14, 0.72);
  border-color: #2c241b;
  --row-text: #8c8273;
  opacity: 0.78;
}
.overlay-shell .filter-row.unknown :is(.filter-name, .stat-source, .tier, .filter-name small) {
  color: var(--row-text);
  background: none;
  border: none;
}
.overlay-shell .filter-row.unknown .stat-source {
  font-size: var(--overlay-font-size);
  font-style: italic;
  white-space: normal;
  max-width: 5em;
}
.overlay-shell .filter-row.unknown .filter-name {
  font-size: calc(13px * var(--overlay-font-scale));
}
.overlay-shell .unknown-block {
  padding-bottom: 0;
  border-bottom: none;
}
.filter-name { white-space: normal; overflow-wrap: anywhere; }
.result-heading { flex-wrap: wrap; }
.listing-head { background: #261e16; }
.listing-price { color: #ffd592; font-variant-numeric: tabular-nums; }
.listing-price, .listing-status, .listing-time { white-space: normal; overflow-wrap: anywhere; }
.listing-price.listing-price--icon {
  display: inline-flex;
  align-items: center;
  gap: calc(4px * var(--overlay-font-scale, 1));
  min-width: 0;
  max-width: 100%;
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
}
.listing-price-amount {
  font-variant-numeric: tabular-nums;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.listing-price-times {
  flex: 0 0 auto;
  color: color-mix(in srgb, #ffd592 50%, var(--text-secondary));
  font-weight: 400;
  font-size: 0.92em;
  line-height: 1;
  user-select: none;
}
.listing-currency-icon {
  flex: 0 0 auto;
  width: calc(19px * var(--overlay-font-scale, 1));
  height: calc(19px * var(--overlay-font-scale, 1));
  object-fit: contain;
  display: block;
  filter: drop-shadow(0 1px 1px rgba(0, 0, 0, 0.72));
}
.distribution-currency-icon {
  width: calc(17px * var(--overlay-font-scale, 1));
  height: calc(17px * var(--overlay-font-scale, 1));
}
.listing .instant { background: #3a2a17; color: #ffce7f; border: 1px solid #795733; }
.listing .travel-btn {
  width: var(--overlay-control-height);
  height: var(--overlay-control-height);
  padding: 0;
  border: none;
  border-radius: 0;
  background: url('./art/portal.png') center / contain no-repeat;
  color: #ffdb60;
  display: grid;
  place-items: center;
}
.listing .travel-btn:hover:not(:disabled),
.listing .travel-btn:focus-visible:not(:disabled) {
  background: url('./art/portal.png') center / contain no-repeat;
  border: none;
  filter: brightness(1.28);
}
.listing .travel-btn:active:not(:disabled) {
  background: url('./art/portal.png') center / contain no-repeat;
  border: none;
  filter: brightness(.85);
}
.travel-btn svg { width: 64%; fill: currentColor; stroke: #ffef99; stroke-width: .8; }
.travel-btn span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.travel-btn.travelling::before {
  content: '';
  width: 50%;
  aspect-ratio: 1;
  border: 2px solid #ffd561;
  border-top-color: transparent;
  border-radius: 50%;
  animation: portal-spin .7s linear infinite;
}
@keyframes portal-spin { to { transform: rotate(360deg); } }
.listing-inline-drawer { background: repeating-linear-gradient(165deg, #171814, #141513 6px, #191917 10px); }
.result-tabs button.active { color: #ffcc83; background: linear-gradient(#1b1007, #552707); border: 1px solid #89643c; }
.action-row button {
  flex: 1;
  min-width: 0;
  min-height: 36px;
  padding: 6px 17px;
  border: 0;
  border-image: url('./art/amber.png') 0 42 fill / 0 16px stretch;
  background: transparent;
  color: #ffca80;
  font-size: var(--overlay-font-size-md);
  font-weight: bold;
  text-shadow: 1px 1px black;
}
.action-row button.primary { flex: 1.3; filter: brightness(1.22); }
.action-row button:hover:not(:disabled) { background: transparent; border-color: transparent; filter: brightness(1.4); }
.action-row button:focus-visible:not(:disabled) { background: transparent; border-color: transparent; filter: brightness(1.32); }
.action-row button:active:not(:disabled) { background: transparent; border-color: transparent; filter: brightness(0.92); }
.action-row button:disabled { background: transparent; border-color: transparent; filter: grayscale(.65); }
.overlay-shell .error-state-card {
  border-color: #594127;
  border-radius: 0;
  background: linear-gradient(180deg, #171411, #10100f);
}
.overlay-shell .error-primary-btn,
.overlay-shell .error-secondary-btn,
.overlay-shell .report-error-btn:not(.report-error-btn--subtle):not(.reported) {
  min-height: 36px;
  padding: 6px 20px;
  border: 0;
  border-image: url('./art/amber.png') 0 42 fill / 0 16px stretch;
  border-radius: 0;
  background: transparent;
  color: #ffca80;
  font-size: var(--overlay-font-size-md);
  font-weight: bold;
  text-shadow: 1px 1px black;
  box-shadow: none;
}
.overlay-shell .error-primary-btn,
.overlay-shell .report-error-btn:not(.report-error-btn--subtle):not(.reported) {
  filter: brightness(1.18);
}
.overlay-shell .error-secondary-btn {
  filter: brightness(0.98);
}
.overlay-shell .error-primary-btn:hover:not(:disabled),
.overlay-shell .error-secondary-btn:hover:not(:disabled),
.overlay-shell .report-error-btn:not(.report-error-btn--subtle):not(.reported):hover:not(:disabled) {
  background: transparent;
  border-color: transparent;
  color: #ffca80;
  filter: brightness(1.4);
}
.overlay-shell .error-primary-btn:focus-visible:not(:disabled),
.overlay-shell .error-secondary-btn:focus-visible:not(:disabled),
.overlay-shell .report-error-btn:not(.report-error-btn--subtle):not(.reported):focus-visible:not(:disabled) {
  background: transparent;
  border-color: transparent;
  color: #ffca80;
  filter: brightness(1.32);
}
.overlay-shell .error-primary-btn:active:not(:disabled),
.overlay-shell .error-secondary-btn:active:not(:disabled),
.overlay-shell .report-error-btn:not(.report-error-btn--subtle):not(.reported):active:not(:disabled) {
  background: transparent;
  border-color: transparent;
  color: #ffca80;
  filter: brightness(0.92);
  transform: none;
}
.overlay-shell .error-primary-btn:disabled,
.overlay-shell .error-secondary-btn:disabled,
.overlay-shell .report-error-btn:not(.report-error-btn--subtle):not(.reported):disabled {
  background: transparent;
  border-color: transparent;
  filter: grayscale(.65);
}
.panel.local-price-bar {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 9px;
  background: linear-gradient(110deg, #211912, #121110 72%);
  border: 1px solid #6b5030;
  box-shadow: inset 0 1px 0 rgba(255, 224, 152, 0.08);
}
.local-price-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
}
.local-price-values {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 7px;
  min-width: 0;
}
.local-price-kicker {
  padding: 1px 5px;
  border: 1px solid #6b5030;
  background: rgba(132, 96, 55, 0.18);
  color: #d8be90;
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.35;
}
.local-price-unit {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: #ffe581;
  font-family: var(--font-numeric);
  font-size: calc(var(--overlay-font-size-md) + 1px);
  font-weight: 700;
  line-height: 1.2;
}
.local-price-num { font-variant-numeric: tabular-nums; }
.local-price-times { color: #b79c6d; font-size: var(--overlay-font-size-xs); font-weight: 500; }
.local-price-icon {
  width: calc(17px * var(--overlay-font-scale, 1));
  height: calc(17px * var(--overlay-font-scale, 1));
}
.local-price-secondary {
  color: #cbb990;
  font-family: var(--font-numeric);
  font-size: var(--overlay-font-size-xs);
}
.local-price-stack {
  padding: 1px 6px;
  border: 1px solid rgba(154, 114, 62, 0.55);
  background: rgba(68, 48, 24, 0.42);
  color: #f3dba4;
  font-family: var(--font-numeric);
  font-size: var(--overlay-font-size-xs);
  font-weight: 600;
}
.local-price-trend {
  font-family: var(--font-numeric);
  font-size: var(--overlay-font-size-xs);
  font-weight: 600;
}
.local-price-trend.is-up { color: #84cf8e; }
.local-price-trend.is-down { color: #df8275; }
.local-price-trend.is-flat { color: var(--text-secondary); }
.local-price-right {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.local-price-confidence {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border: 1px solid #59442a;
  background: rgba(20, 17, 14, 0.85);
  color: #d6c5a3;
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.4;
  white-space: nowrap;
}
.local-price-confidence-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: 0 0 auto;
}
.local-price-confidence.is-high {
  border-color: rgba(114, 186, 126, 0.46);
  color: #c9e6cd;
}
.local-price-confidence.is-high .local-price-confidence-dot { background: #6cc97f; }
.local-price-confidence.is-medium {
  border-color: rgba(212, 164, 82, 0.5);
  color: #ebd3a2;
}
.local-price-confidence.is-medium .local-price-confidence-dot { background: #e3b35c; }
.local-price-confidence.is-low {
  border-color: rgba(208, 114, 102, 0.5);
  color: #eab9b2;
}
.local-price-confidence.is-low .local-price-confidence-dot { background: #d9776c; }
.local-price-query-btn {
  min-height: calc(23px + (var(--overlay-font-scale, 1) - 1) * 6px);
  padding: 2px 9px;
  border: 1px solid #8c6738;
  border-radius: 1px;
  background: linear-gradient(180deg, #3c2a16, #24190d);
  color: #ffd78d;
  font-size: var(--overlay-font-size-xs);
  font-weight: 600;
  white-space: nowrap;
}
.local-price-query-btn:hover:not(:disabled) {
  background: linear-gradient(180deg, #4b351c, #2f2111);
  border-color: #b7894c;
  color: #ffeaaf;
  filter: brightness(1.12);
}
.local-price-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 3px 8px;
  color: var(--text-secondary);
  font-size: var(--overlay-font-size-2xs);
  line-height: 1.35;
}
.local-price-hint {
  color: #c2ab84;
}
</style>

<style>
html .el-popper.el-select__popper.poe-price-select-popper {
  background: rgba(6, 5, 4, 0.94);
  border: 1px solid #846037;
  border-radius: 0;
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.78);
  color: #d2bf96;
  --el-bg-color-overlay: rgba(6, 5, 4, 0.94);
  --el-border-color-light: #846037;
  --el-fill-color-light: #8f6537;
  --el-text-color-regular: #d2bf96;
  --el-color-primary: #fff2cf;
}

html .el-popper.el-select__popper.poe-price-select-popper .el-popper__arrow {
  display: none;
}

html .el-popper.el-select__popper.poe-price-select-popper .el-select-dropdown {
  background: transparent;
}

html .el-popper.el-select__popper.poe-price-select-popper .el-select-dropdown__list {
  padding: 0;
  margin: 0;
}

html .el-popper.el-select__popper.poe-price-select-popper .el-select-dropdown__item {
  display: flex;
  align-items: center;
  height: auto;
  min-height: calc(26px * var(--overlay-font-scale, 1));
  line-height: 1.4;
  padding: 4px 10px;
  font-size: var(--overlay-font-size, 12px);
  color: #d2bf96;
  background: transparent;
  border-bottom: 1px solid rgba(116, 87, 49, 0.35);
  transition: background-color 0.1s ease, color 0.1s ease;
}

html .el-popper.el-select__popper.poe-price-select-popper .el-select-dropdown__item:last-child {
  border-bottom: none;
}

html .el-popper.el-select__popper.poe-price-select-popper .el-select-dropdown__item.is-selected {
  background: rgba(143, 101, 55, 0.45);
  color: #f2e2bb;
  font-weight: 600;
}

html .el-popper.el-select__popper.poe-price-select-popper .el-select-dropdown__item:not(.is-disabled):hover,
html .el-popper.el-select__popper.poe-price-select-popper .el-select-dropdown__item.is-hovering:not(.is-disabled),
html .el-popper.el-select__popper.poe-price-select-popper .el-select-dropdown__item.is-selected:not(.is-disabled):hover,
html .el-popper.el-select__popper.poe-price-select-popper .el-select-dropdown__item.is-selected.is-hovering:not(.is-disabled) {
  background: #8f6537;
  color: #fff2cf;
}

html .el-popper.el-select__popper.poe-price-select-popper .el-select-dropdown__item.is-disabled {
  color: #6b6154;
  background: transparent;
}

html .el-popper.el-select__popper.poe-price-select-popper .el-scrollbar__bar.is-vertical .el-scrollbar__thumb {
  background-color: rgba(132, 96, 55, 0.65);
  border-radius: 0;
}
</style>
