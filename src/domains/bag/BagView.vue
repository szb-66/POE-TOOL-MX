<template>
  <PrimaryPageShell
    ref="shellRef"
    v-model:active-tab="activeTab"
    class="bag-page"
    :tabs="BAG_TABS"
    help-page-id="bag"
    @tab-change="handleStorageTabChange"
  >

    <template v-if="bagStore.isStashing || stashPickupStore.running || junfengStore.running || bestiaryStore.running || isChaosRecipeActive" #tabs-extra>
      <div class="running-tasks" role="group" aria-label="运行中的存取任务">
        <span class="running-label">运行中</span>
        <el-button v-if="bagStore.isStashing" size="small" type="danger" :icon="VideoPause" @click="handleStopStash">
          停止入库
        </el-button>
        <el-button v-if="stashPickupStore.running" size="small" type="danger" :icon="VideoPause" @click="stopPickup(stashPickupStore)">
          停止仓库取件
        </el-button>
        <el-button v-if="junfengStore.running" size="small" type="danger" :icon="VideoPause" @click="stopPickup(junfengStore)">
          停止君锋镇取件
        </el-button>
        <el-button v-if="isChaosRecipeActive" size="small" type="danger" :icon="VideoPause" @click="stopChaosRecipe">
          停止商店配方
        </el-button>
        <el-button v-if="bestiaryStore.running" size="small" type="danger" :icon="VideoPause" @click="stopPickup(bestiaryStore)">
          停止魔物园取件
        </el-button>
      </div>
    </template>

    <template v-if="activeTab === 'inbound'">
      <div class="section-header"><h3 class="section-title">背包安全入库</h3></div>
            <el-card class="section-card module-summary-card">
              <el-form label-width="120px" label-position="left" class="module-summary-grid">
                <el-form-item class="module-summary-item">
                  <template #label>
                    <span class="label-with-help">
                      启用功能
                      <el-tooltip content="持续检测普通仓库与背包，并在游戏内提供自动入库按钮" placement="top">
                        <el-icon class="help-icon" tabindex="0" aria-label="背包安全入库启用说明"><QuestionFilled /></el-icon>
                      </el-tooltip>
                    </span>
                  </template>
                  <el-switch :model-value="bagStore.moduleEnabled" @change="handleModuleToggle" />
                </el-form-item>
                <el-form-item label="检测状态" class="module-summary-item">
                  <el-tag :type="detectionStatus.type">{{ detectionStatus.text }}</el-tag>
                </el-form-item>
                <el-form-item class="module-summary-item">
                  <template #label>
                    <span class="label-with-help">
                      传奇强入
                      <el-tooltip content="开启后，所有传奇品质物品（含装备、药剂等）会先正常尝试入库一次，仅当无法正常转移时才追加 Shift 强制转移到当前目标界面" placement="top">
                        <el-icon class="help-icon" tabindex="0" aria-label="传奇强入说明"><QuestionFilled /></el-icon>
                      </el-tooltip>
                    </span>
                  </template>
                  <el-switch :model-value="bagStore.forceUniqueStash" @change="setForceUniqueStash" />
                </el-form-item>
                <el-form-item class="module-summary-item">
                  <template #label>
                    <span class="label-with-help">
                      视觉判空
                      <el-tooltip
                        content="开启后先通过画面识别背包内有物品的非保护格并逐一存入，不受连续空格数量限制；关闭后按「设置 → 连续空格判空阈值」提前停止（若你习惯把不存的杂物放在背包最右侧且未标保护格，建议关闭或标记右侧保护格）。"
                        placement="top"
                        popper-style="max-width: 340px"
                      >
                        <el-icon class="help-icon" tabindex="0" aria-label="视觉判空说明"><QuestionFilled /></el-icon>
                      </el-tooltip>
                    </span>
                  </template>
                  <el-switch :model-value="bagStore.visualOccupancyEnabled" @change="setVisualOccupancyEnabled" />
                </el-form-item>
                <el-form-item class="module-summary-item">
                  <template #label>
                    <span class="label-with-help">
                      入库速度
                      <el-tooltip content="自适应极限模式按当前机型帧率与剪贴板响应自动调速并启用空格预筛与防踢线限流；切回固定时序则严格按全局操作延迟执行" placement="top">
                        <el-icon class="help-icon" tabindex="0" aria-label="入库速度模式说明"><QuestionFilled /></el-icon>
                      </el-tooltip>
                    </span>
                  </template>
                  <el-radio-group :model-value="effectiveBagSpeedMode" size="small" @change="setSpeedMode">
                    <el-radio-button v-for="mode in BAG_SPEED_MODES" :key="mode" :value="mode">
                      {{ BAG_SPEED_MODE_LABELS[mode] }}
                    </el-radio-button>
                  </el-radio-group>
                </el-form-item>
                <el-form-item v-if="effectiveBagSpeedMode === 'adaptive'" label="本机画像" class="module-summary-item">
                  <div class="speed-profile-row">
                    <span class="speed-profile-text">{{ speedProfileSummaryText }}</span>
                    <el-button
                      size="small"
                      plain
                      :disabled="!bagStore.speedProfile"
                      @click="handleResetSpeedProfile"
                    >
                      重置测速画像
                    </el-button>
                  </div>
                </el-form-item>
                <el-form-item class="module-summary-item">
                  <template #label>
                    <span class="label-with-help">
                      背包网格
                      <el-tooltip content="仅校准右侧原生 12×5（60 格）背包外框；更换分辨率或移动游戏窗口后可在此重新校准" placement="top">
                        <el-icon class="help-icon" tabindex="0" aria-label="背包网格校准说明"><QuestionFilled /></el-icon>
                      </el-tooltip>
                    </span>
                  </template>
                  <div class="inventory-grid-row">
                    <span
                      class="inventory-grid-text"
                      :class="{ 'is-unconfigured': !isInventoryGridConfigured }"
                    >
                      {{ inventoryGridSummaryText }}
                    </span>
                    <el-button
                      size="small"
                      plain
                      :disabled="bagStore.isStashing"
                      @click="openInventoryGridRecalibration"
                    >
                      {{ isInventoryGridConfigured ? '重新校准' : '校准网格' }}
                    </el-button>
                  </div>
                </el-form-item>
                <el-form-item label="入库通道" class="module-summary-detail">
                  <el-tag
                    :type="stashChannelStatus.tagType"
                    effect="plain"
                    class="stash-channel-tag"
                    data-testid="bag-stash-channel"
                  >
                    {{ stashChannelStatus.label }}
                  </el-tag>
                </el-form-item>
                <el-form-item v-if="bagStore.isStashing" label="扫描进度" class="module-summary-detail">
                  <el-progress :percentage="bagStore.stashProgress" :text-inside="true" :stroke-width="20" />
                </el-form-item>
                <el-form-item v-if="hasRunStats" label="本轮统计" class="module-summary-detail">
                  <div class="stats-row">
                    <el-tag type="success">已入库 {{ bagStore.stashStats.stashedSlots }}</el-tag>
                    <el-tag>跳过占位 {{ bagStore.stashStats.skippedOccupiedSlots }}</el-tag>
                    <el-tag type="warning">黑名单 {{ bagStore.stashStats.blacklistedSlots }}</el-tag>
                    <el-tag type="info">空格 {{ bagStore.stashStats.emptySlots }}</el-tag>
                    <el-tag type="danger">未识别 {{ bagStore.stashStats.unreadableSlots }}</el-tag>
                  </div>
                </el-form-item>
                <el-form-item v-if="!bagStore.isStashing && isAbnormalStop(bagStore.lastStopReason)" label="停止原因" class="module-summary-detail">
                  <div class="configuration-correction-alert">
                    <el-alert :closable="false" type="warning" :title="formatBagStopReason(bagStore.lastStopReason)" />
                    <el-button v-if="bagCorrectionIssue" type="warning" plain @click="openBagCorrection">
                      重新配置
                    </el-button>
                    <el-button v-else plain @click="shellRef?.openHelp()">查看说明</el-button>
                  </div>
                </el-form-item>
              </el-form>
            </el-card>

            <ModuleInterfaceTemplatesCollapsible
              class="inbound-templates-section"
              title="界面识别模板"
              description="入库功能需要识别仓库与背包顶部标题；此处修改与「设置 → 界面识别」实时同步。"
              :template-types="['stashTitle', 'inventoryTitle']"
              :columns="2"
            />

            <div class="inbound-config-grid">
              <section class="inbound-config">
                <div class="section-header">
                  <h3 class="section-title label-with-help">
                    背包格子布局
                    <el-tooltip content="点击格子可切换是否执行自动入库。" placement="top">
                      <el-icon class="help-icon" tabindex="0" aria-label="背包格子布局说明"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </h3>
                </div>
                <el-card class="section-card inventory-layout-card">
              <el-form label-width="120px" label-position="left" class="inventory-layout-settings">
                <el-form-item label="额外背包">
                  <el-switch
                    :model-value="bagStore.inventoryLayout.extraEnabled"
                    @change="setExtraInventoryEnabled"
                  />
                </el-form-item>
                <el-form-item label="额外列数">
                  <el-input-number
                    :model-value="bagStore.inventoryLayout.extraColumns"
                    :min="1"
                    :max="INVENTORY_LAYOUT.maxExtraColumns"
                    :step="1"
                    :disabled="!bagStore.inventoryLayout.extraEnabled"
                    @change="setExtraInventoryColumns"
                  />
                </el-form-item>
              </el-form>

              <div class="inventory-layout-scroll">
                <div class="inventory-layout">
                  <div v-if="extraColumns.length" class="inventory-region inventory-region--extra">
                    <div class="inventory-region__label">额外背包</div>
                    <div class="inventory-columns">
                      <div v-for="column in extraColumns" :key="column" class="inventory-column">
                        <button
                          v-for="row in inventoryRows"
                          :key="slotKey(column, row)"
                          type="button"
                          class="inventory-slot inventory-slot--extra"
                          :class="{ 'is-excluded': isSlotExcluded(column, row) }"
                          :aria-label="slotAriaLabel(column, row)"
                          :aria-pressed="isSlotExcluded(column, row)"
                          @click="toggleExcludedSlot(column, row)"
                        >
                          <span v-if="isSlotExcluded(column, row)">×</span>
                        </button>
                      </div>
                    </div>
                  </div>
                  <div class="inventory-region inventory-region--native">
                    <div class="inventory-region__label">原生背包</div>
                    <div class="inventory-columns">
                      <div v-for="column in nativeColumns" :key="column" class="inventory-column">
                        <button
                          v-for="row in inventoryRows"
                          :key="slotKey(column, row)"
                          type="button"
                          class="inventory-slot"
                          :class="{ 'is-excluded': isSlotExcluded(column, row) }"
                          :aria-label="slotAriaLabel(column, row)"
                          :aria-pressed="isSlotExcluded(column, row)"
                          @click="toggleExcludedSlot(column, row)"
                        >
                          <span v-if="isSlotExcluded(column, row)">×</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div class="inventory-layout-footer">
                <div class="inventory-legend">
                  <span><i class="legend-swatch"></i>自动入库</span>
                  <span><i class="legend-swatch is-excluded"></i>不执行入库</span>
                  <span>已禁用 {{ bagStore.inventoryLayout.excludedSlots.length }} 格</span>
                </div>
                <el-button
                  type="danger"
                  plain
                  :disabled="bagStore.inventoryLayout.excludedSlots.length === 0"
                  @click="clearExcludedSlots"
                >
                  清空选择
                </el-button>
              </div>
                </el-card>
              </section>

              <section class="inbound-config">
                <div class="section-header">
                  <h3 class="section-title label-with-help">
                    物品黑名单
                    <el-tooltip content="命中任一规则的物品会留在背包；统计按扫描格数计算。" placement="top">
                      <el-icon class="help-icon" tabindex="0" aria-label="物品黑名单说明"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </h3>
                </div>
                <el-card class="section-card blacklist-card">
              <div class="rule-editor">
                <el-select v-model="draftRule.field" style="width: 150px">
                  <el-option v-for="field in BAG_BLACKLIST_FIELDS" :key="field" :label="BAG_BLACKLIST_FIELD_LABELS[field]" :value="field" />
                </el-select>
                <el-select v-model="draftRule.matchMode" style="width: 130px">
                  <el-option
                    v-for="mode in BAG_BLACKLIST_MATCH_MODES"
                    :key="mode"
                    :label="BAG_BLACKLIST_MATCH_MODE_LABELS[mode]"
                    :value="mode"
                  />
                </el-select>
                <el-input v-model="draftRule.keyword" placeholder="输入匹配关键词" clearable @keyup.enter="addBlacklistRule" />
                <el-button type="primary" @click="addBlacklistRule">添加</el-button>
              </div>
              <el-table v-if="bagStore.blacklist.length" :data="bagStore.blacklist" class="rule-table">
                <el-table-column label="生效" width="90">
                  <template #default="scope">
                    <el-switch
                      :model-value="scope.row.enabled"
                      @change="toggleBlacklistRule(scope.$index, $event)"
                    />
                  </template>
                </el-table-column>
                <el-table-column label="匹配字段" width="160">
                  <template #default="scope">{{ BAG_BLACKLIST_FIELD_LABELS[scope.row.field] }}</template>
                </el-table-column>
                <el-table-column label="匹配方式" width="120">
                  <template #default="scope">{{ BAG_BLACKLIST_MATCH_MODE_LABELS[scope.row.matchMode] }}</template>
                </el-table-column>
                <el-table-column prop="keyword" label="匹配关键词" />
                <el-table-column label="操作" width="100">
                  <template #default="scope">
                    <el-button link type="danger" @click="removeBlacklistRule(scope.$index)">删除</el-button>
                  </template>
                </el-table-column>
              </el-table>
              <el-empty v-else description="暂无黑名单规则" :image-size="60" />
                </el-card>
              </section>
            </div>
    </template>
    <template v-else>
            <el-alert v-if="pickupPending" type="warning" :closable="false" show-icon class="pickup-verification-note"
              title="当前服务器暂未开放仓库取件、商店配方或君锋镇"
              description="本服标题模板、网格和高亮模型分别保存；请查看设置页的功能可用状态。" />
            <div class="pickup-feature-grid">
              <section class="pickup-feature bag-section-anchor" data-bag-section="stash-pickup">
                <div class="section-header">
                  <h3 class="section-title label-with-help">
                    仓库自动取件
                    <el-tooltip content="默认使用当前高亮模型取件，自动识别普通仓库 12×12 和大型仓库 24×24：搜索框为空时全部物品都会高亮并取出；输入筛选后，只取出筛选结果；模糊格会跳过。请先运行检测预览。" placement="top">
                      <el-icon class="help-icon" tabindex="0" aria-label="仓库自动取件说明"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </h3>
                </div>
                <el-card class="section-card">
              <el-form label-width="140px" label-position="left" class="stash-pickup-settings">
                <el-form-item label="启用功能">
                  <el-switch
                    :disabled="!stashPickupInputAvailable"
                    :model-value="stashPickupStore.settings.enabled"
                    @change="toggleStashPickup"
                  />
                </el-form-item>
                <el-form-item label="共享取件浮窗">
                  <div class="bestiary-inline-control">
                    <span class="inventory-grid-text">仓库取件、商店配方与君锋镇共用</span>
                    <el-button size="small" plain @click="resetPickupControlOverlayPosition">
                      重置默认位置
                    </el-button>
                  </div>
                </el-form-item>
                <div class="shared-configuration-list">
                  <ModuleInterfaceTemplatesCollapsible
                    title="界面识别模板"
                    :template-types="['stashTitle', 'inventoryTitle']"
                    :columns="1"
                    :bordered="false"
                  />
                </div>
                <div class="shared-configuration-list bag-section-anchor" data-bag-section="stash-grid-calibration">
                  <div class="shared-calibration-caption">共享仓库网格校准（仓库自动取件与商店配方共用 · 普通与大型共用）</div>
                  <StashGridConfigurationField
                    v-for="entry in calibrationOptions"
                    :key="entry.key"
                    :kind="entry.key"
                    :label="entry.label"
                    :calibration="interfaceStore.stashGridCalibration[entry.key]"
                    show-guide
                    show-auto-locate
                    @pick="calibrateStashPickupGrid(entry.key)"
                    @commit-auto-locate="payload => handleAutoLocateStashPickupGrid(entry.key, payload)"
                  />
                </div>
              </el-form>
              <div class="stash-pickup-actions">
                <el-button
                  :loading="stashPickupStore.busy"
                  :disabled="!stashPickupStore.settings.enabled"
                  @click="previewStashPickup"
                >检测预览</el-button>
                <el-tag :type="stashPickupStatus.type">{{ stashPickupStatus.text }}</el-tag>
                <el-tag>候选格 {{ stashPickupStore.state.candidateCells }}</el-tag>
                <el-tag :type="stashPickupStore.state.uncertainCells ? 'warning' : 'info'">模糊格 {{ stashPickupStore.state.uncertainCells }}</el-tag>
                <el-tag type="info">剩余 {{ stashPickupStore.state.remainingCells }}</el-tag>
                <el-tag type="success">已取 {{ stashPickupStore.state.pickedItems }}</el-tag>
                <el-tag v-if="stashPickupStore.state.modelVersion">模型 {{ stashPickupStore.state.modelVersion }}</el-tag>
              </div>
              <div v-if="!stashPickupStore.running && isAbnormalStop(stashPickupStore.state.reason)" class="configuration-correction-alert">
                <el-alert :title="stashPickupStopReason" type="warning" :closable="false" />
                <el-button v-if="stashPickupCorrectionIssue" type="warning" plain @click="openStashPickupCorrection">
                  重新配置
                </el-button>
                <el-button v-else plain @click="shellRef?.openHelp()">查看说明</el-button>
              </div>
              <div v-if="stashPickupStore.preview" class="stash-pickup-preview">
                <div>
                  {{ stashPickupStore.preview.layout }}×{{ stashPickupStore.preview.layout }} ·
                  {{ stashPickupStore.preview.candidateCells }} 个候选格 ·
                  {{ stashPickupStore.preview.uncertainCells || 0 }} 个模糊格 ·
                  模型 {{ stashPickupStore.preview.modelVersion || '未就绪' }}
                </div>
                <HighlightGridPreview
                  :image-src="stashPickupStore.preview.rawImageDataUrl || stashPickupStore.preview.imageDataUrl"
                  alt="仓库检测预览"
                  :cells="stashPickupStore.preview.cells || []"
                  :columns="stashPickupStore.preview.layout"
                  :rows="stashPickupStore.preview.layout"
                  decision-mode
                />
              </div>
                </el-card>
              </section>

              <section class="pickup-feature bag-section-anchor" data-bag-section="junfeng">
                <div class="section-header">
                  <h3 class="section-title label-with-help">
                    君锋镇取出高亮
                    <el-tooltip content="正式取件只截取一次奖励网格，不操作搜索框。低置信格会安全停止，不会自动点击。" placement="top">
                      <el-icon class="help-icon" tabindex="0" aria-label="君锋镇取出高亮说明"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </h3>
                </div>
                <el-card class="section-card junfeng-card">
              <el-form label-width="140px" label-position="left" class="junfeng-settings">
                <el-form-item label="启用功能">
                  <el-switch
                    :disabled="!junfengInputAvailable"
                    :model-value="junfengStore.settings.enabled"
                    @change="toggleJunfeng"
                  />
                </el-form-item>
                <div class="shared-configuration-list">
                  <TemplateCaptureConfigurationField
                    type="junfengRewardTitle"
                    region-key="junfengRewardRegion"
                    label="君锋镇奖励标题模板"
                    show-guide
                    show-reset
                  />
                  <ModuleInterfaceTemplatesCollapsible
                    title="共享背包标题模板"
                    :template-types="['inventoryTitle']"
                    :columns="1"
                    :bordered="false"
                  />
                  <StashGridConfigurationField
                    kind="junfeng"
                    label="12×11 奖励网格"
                    :calibration="junfengStore.settings.gridRegion"
                    show-guide
                    @pick="calibrateJunfengGrid"
                  />
                </div>
              </el-form>
              <div class="stash-pickup-actions">
                <el-button :loading="junfengStore.busy" @click="previewJunfeng">检测预览</el-button>
                <el-tag :type="junfengStatus.type">{{ junfengStatus.text }}</el-tag>
                <el-tag>候选物品 {{ junfengStore.state.candidateItems }}</el-tag>
                <el-tag :type="junfengStore.state.uncertainCells ? 'warning' : 'info'">模糊格 {{ junfengStore.state.uncertainCells }}</el-tag>
                <el-tag type="success">已取 {{ junfengStore.state.pickedItems }}</el-tag>
              </div>
              <div v-if="!junfengStore.running && isAbnormalStop(junfengStore.state.reason)" class="configuration-correction-alert">
                <el-alert :title="junfengStopReason" type="warning" :closable="false" />
                <el-button v-if="junfengCorrectionIssue" type="warning" plain @click="openJunfengCorrection">
                  重新配置
                </el-button>
                <el-button v-else plain @click="shellRef?.openHelp()">查看说明</el-button>
              </div>
              <div v-if="junfengStore.preview" class="junfeng-preview">
                <div class="junfeng-preview__summary">
                  模型 {{ junfengStore.preview.modelVersion || '未就绪' }} ·
                  候选 {{ junfengStore.preview.candidateItems || 0 }} ·
                  模糊 {{ junfengStore.preview.uncertainCells || 0 }}
                </div>
                <el-alert
                  v-if="junfengStore.preview.modelError"
                  :title="`模型不可用：${junfengStore.preview.modelError}`"
                  type="warning"
                  :closable="false"
                />
                <HighlightGridPreview
                  :image-src="junfengStore.preview.rawImageDataUrl || junfengStore.preview.imageDataUrl"
                  alt="君锋镇奖励检测预览"
                  :cells="junfengStore.preview.cells || []"
                  :columns="12"
                  :rows="11"
                  decision-mode
                />
              </div>
                </el-card>
              </section>

              <section class="pickup-feature pickup-feature--full bag-section-anchor" data-bag-section="recipe">
                <div class="section-header">
                  <h3 class="section-title label-with-help">
                    商店配方取件
                    <el-tooltip content="计算混沌石、机会石、富豪石、崇高石、幻色石、工匠石、链结石七类商店配方，并在游戏内共享取件浮窗中刷新、预览高亮与自动取件；仓库网格与上方仓库自动取件共用。" placement="top">
                      <el-icon class="help-icon" tabindex="0" aria-label="商店配方取件说明"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </h3>
                </div>
                <ChaosRecipePanel @locate-grid-calibration="focusBagSection('stash-grid-calibration')" />
              </section>

              <section class="pickup-feature pickup-feature--full bag-section-anchor" data-bag-section="bestiary">
                <div class="section-header">
                  <h3 class="section-title label-with-help">
                    魔物园自动取件
                    <el-tooltip content="识别猎魔笔记“已捕获的魔物”页签后在游戏内显示悬浮按钮，自动将魔物批量封印取出至 12×5 背包空位，跳过保护格并在取满或取空时自动停止。" placement="top">
                      <el-icon class="help-icon" tabindex="0" aria-label="魔物园自动取件说明"><QuestionFilled /></el-icon>
                    </el-tooltip>
                  </h3>
                </div>
                <el-card class="section-card bestiary-card">
                  <el-alert
                    type="warning"
                    show-icon
                    :closable="false"
                    class="bestiary-prereq-alert"
                    title="需先传送至魔物园，再打开猎魔笔记（已捕获魔物页签）与背包"
                  />
                  <el-form label-width="120px" label-position="left" class="bestiary-settings">
                    <el-form-item label="启用功能">
                      <el-switch
                        :model-value="bestiaryStore.settings.enabled"
                        @change="toggleBestiary"
                      />
                    </el-form-item>
                    <el-form-item label="背包区域">
                      <div class="inventory-grid-row">
                        <span
                          class="inventory-grid-text"
                          :class="{ 'is-unconfigured': !isInventoryGridConfigured }"
                        >
                          {{ inventoryGridSummaryText }}
                        </span>
                        <el-button
                          size="small"
                          :type="isInventoryGridConfigured ? 'default' : 'warning'"
                          plain
                          :disabled="bestiaryStore.running"
                          @click="openInventoryGridRecalibration"
                        >
                          {{ isInventoryGridConfigured ? '重新校准' : '校准背包网格' }}
                        </el-button>
                      </div>
                    </el-form-item>
                    <el-form-item label="界面识别">
                      <div class="bestiary-inline-control">
                        <el-radio-group
                          :model-value="bestiaryStore.settings.detectionMode"
                          size="small"
                          :disabled="bestiaryStore.running"
                          @change="setBestiaryDetectionMode"
                        >
                          <el-radio-button value="default">默认推荐（橙色兽骨书签）</el-radio-button>
                          <el-radio-button value="custom">自定义框选</el-radio-button>
                        </el-radio-group>
                      </div>
                    </el-form-item>
                    <el-form-item label="悬浮按钮">
                      <div class="bestiary-inline-control">
                        <el-button size="small" plain @click="resetBestiaryOverlayPosition">
                          重置按钮默认位置
                        </el-button>
                      </div>
                    </el-form-item>
                    <div v-if="bestiaryStore.settings.detectionMode === 'custom'" class="shared-configuration-list bestiary-custom-template bestiary-settings--full">
                      <TemplateCaptureConfigurationField
                        type="bestiaryBookmarkTitle"
                        region-key="bestiaryBookmarkRegion"
                        label="猎魔笔记识别模板"
                        show-guide
                        show-reset
                        @configured="syncBestiaryAfterConfigChange"
                      />
                    </div>
                    <el-form-item label="执行坐标" class="bestiary-settings--full bestiary-point-item">
                      <div class="bestiary-point-wrap">
                        <div class="bestiary-point-row">
                          <template v-if="bestiaryStore.settings.clickPointMode === 'custom' && bestiaryStore.settings.customClickPoint">
                            <CoordinateConfigurationField
                              :model-value="bestiaryStore.settings.customClickPoint"
                              :loading="pickingBestiaryPoint"
                              :disabled="bestiaryStore.running"
                              show-pick-text
                              pick-text="获取位置"
                              pick-title="点击获取魔物卡片当前位置坐标"
                              @change="updateBestiaryClickPoint"
                              @pick="pickBestiaryClickPoint"
                            />
                            <el-button
                              size="small"
                              plain
                              :disabled="bestiaryStore.running"
                              @click="resetBestiaryClickPoint"
                            >
                              恢复默认
                            </el-button>
                          </template>
                          <template v-else>
                            <span class="inventory-grid-text">默认（首张魔物卡片中心，按分辨率自动适配）</span>
                            <el-button
                              size="small"
                              plain
                              :loading="pickingBestiaryPoint"
                              :disabled="bestiaryStore.running"
                              @click="pickBestiaryClickPoint"
                            >
                              点击获取当前位置坐标
                            </el-button>
                          </template>
                        </div>
                        <CalibrationVisualExample guide-key="bestiary.click-point" variant="thumb" />
                      </div>
                    </el-form-item>
                  </el-form>
                  <div class="stash-pickup-actions">
                    <el-tag :type="bestiaryStatus.type">{{ bestiaryStatus.text }}</el-tag>
                    <el-tag type="success">已取 {{ bestiaryStore.state.withdrawnCount }}</el-tag>
                    <el-tag type="info">可用空位 {{ bestiaryStore.state.emptySlotsCount }}</el-tag>
                  </div>
                  <div v-if="!bestiaryStore.running && isBestiaryNoticeStop(bestiaryStore.state.reason)" class="configuration-correction-alert">
                    <el-alert :title="bestiaryStopReason" :type="bestiaryStopAlertType" :closable="false" />
                    <el-button
                      v-if="bestiaryStore.state.configurationIssueId === 'inventory.grid'"
                      type="warning"
                      plain
                      @click="openInventoryGridRecalibration"
                    >
                      去校准背包
                    </el-button>
                  </div>
                </el-card>
              </section>
            </div>
    </template>
  </PrimaryPageShell>
</template>

<script setup>
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { QuestionFilled, VideoPause } from '@element-plus/icons-vue'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import { electronApi } from '@/api/electron'
import { useBagStore } from '@/stores/bag'
import { useStashPickupStore } from '@/stores/stashPickup'
import { useJunfengStore } from '@/stores/junfeng'
import { useBestiaryStore } from '@/stores/bestiary'
import { useChaosRecipeStore } from '@/stores/chaosRecipe'
import { useInterfaceDetectionStore } from '@/stores/interfaceDetection'
import { useMapTrackerStore } from '@/stores/mapTracker'
import { useSettingsStore } from '@/domains/settings/settingsStore.js'
import ChaosRecipePanel from '@/domains/shop/ChaosRecipePanel.vue'
import HighlightGridPreview from '@/components/highlight/HighlightGridPreview.vue'
import CalibrationVisualExample from '@/components/configuration/CalibrationVisualExample.vue'
import CoordinateConfigurationField from '@/components/configuration/CoordinateConfigurationField.vue'
import StashGridConfigurationField from '@/components/configuration/StashGridConfigurationField.vue'
import TemplateCaptureConfigurationField from '@/components/configuration/TemplateCaptureConfigurationField.vue'
import ModuleInterfaceTemplatesCollapsible from '@/components/configuration/ModuleInterfaceTemplatesCollapsible.vue'
import { formatBestiaryStopReason } from '../../../shared/bestiaryConfig.js'
import {
  formatBagStopReason,
  refreshBagSpeedProfile,
  resetBagSpeedProfile,
  setBagModuleEnabled,
  retryBagDetectionAfterTemplateChange,
  stopBagStash,
  updateBagRuntimeConfig
} from '@/utils/bagService'
import { readPersistentTab, writePersistentTab } from '@/utils/tabPersistence'
import {
  BAG_BLACKLIST_FIELDS,
  BAG_BLACKLIST_FIELD_LABELS,
  BAG_BLACKLIST_MATCH_MODES,
  BAG_BLACKLIST_MATCH_MODE_LABELS,
  BAG_SPEED_MODES,
  BAG_SPEED_MODE_LABELS,
  INVENTORY_LAYOUT,
  resolveBagDetectionStatus,
  resolveBagStashChannelStatus
} from '../../../shared/bagConfig.js'
import {
  collectBagConfigurationIssues,
  collectInventoryGridConfigurationIssues,
  collectJunfengConfigurationIssues,
  collectStashPickupConfigurationIssues,
  CONFIGURATION_ACTIONS,
  CONFIGURATION_MODULES,
  isConfiguredGrid,
  suspectedInventoryGridIssue
} from '@/domains/configurationGuide/configurationIssues.js'
import { configurationIssueFromFailure } from '@/domains/configurationGuide/configurationFailures.js'
import { openConfigurationCorrectionGuide } from '@/domains/configurationGuide/configurationCorrection.js'
import { runWithConfigurationGuide } from '@/domains/configurationGuide/configurationGuideStore.js'
import { currentServer } from '@/utils/serverContext.js'

const route = useRoute()
const router = useRouter()
const shellRef = ref(null)
const bagStore = useBagStore()
const stashPickupInputAvailable = currentServer.id === 'cn' || currentServer.capabilities['stash-pickup']?.gameInputAvailable === true
const junfengInputAvailable = currentServer.id === 'cn' || currentServer.capabilities.junfeng?.gameInputAvailable === true
const recipeInputAvailable = currentServer.id === 'cn' || currentServer.capabilities.recipe?.gameInputAvailable === true
const pickupPending = currentServer.id === 'international' && (!stashPickupInputAvailable || !junfengInputAvailable || !recipeInputAvailable)
const stashPickupStore = useStashPickupStore()
const junfengStore = useJunfengStore()
const bestiaryStore = useBestiaryStore()
const chaosRecipeStore = useChaosRecipeStore()
const isChaosRecipeActive = computed(() => ['running', 'paused'].includes(chaosRecipeStore.automation.status))
const pickingBestiaryPoint = ref(false)
const interfaceStore = useInterfaceDetectionStore()
const mapTrackerStore = useMapTrackerStore()
const settingsStore = useSettingsStore()
const STORAGE_TAB_STORAGE_KEY = 'storage.activeTab'
const BAG_TABS = [
  { name: 'inbound', label: '入库' },
  { name: 'pickup', label: '取件' }
]
const STORAGE_TABS = ['inbound', 'pickup']
const PICKUP_SECTIONS = new Set(['stash-pickup', 'stash-grid-calibration', 'junfeng', 'recipe', 'bestiary'])
const activeTab = ref(resolveInitialStorageTab())
let sectionLocateTimer = null
let sectionHighlightTimer = null
let highlightedSectionEl = null

function resolveInitialStorageTab() {
  const rawSection = typeof route.query.section === 'string' ? route.query.section.trim() : ''
  if (rawSection && PICKUP_SECTIONS.has(rawSection)) return writePersistentTab(STORAGE_TAB_STORAGE_KEY, 'pickup', STORAGE_TABS, 'inbound')
  const rawTab = typeof route.query.tab === 'string' ? route.query.tab.trim() : ''
  if (STORAGE_TABS.includes(rawTab)) return writePersistentTab(STORAGE_TAB_STORAGE_KEY, rawTab, STORAGE_TABS, 'inbound')
  return readPersistentTab(STORAGE_TAB_STORAGE_KEY, STORAGE_TABS, 'inbound')
}

function clearSectionHighlight() {
  if (sectionLocateTimer) { clearTimeout(sectionLocateTimer); sectionLocateTimer = null }
  if (sectionHighlightTimer) { clearTimeout(sectionHighlightTimer); sectionHighlightTimer = null }
  if (highlightedSectionEl) {
    highlightedSectionEl.classList.remove('is-section-highlighted')
    highlightedSectionEl = null
  }
}

function focusBagSection(sectionId, attempt = 0) {
  if (!sectionId || typeof document === 'undefined') return
  clearSectionHighlight()
  const root = shellRef.value?.contentEl || document
  const target = root.querySelector?.(`[data-bag-section="${sectionId}"]`) || null
  if (!target) {
    if (attempt < 20) {
      sectionLocateTimer = setTimeout(() => focusBagSection(sectionId, attempt + 1), 60)
    }
    return
  }
  target.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  target.classList.remove('is-section-highlighted')
  void target.offsetWidth
  target.classList.add('is-section-highlighted')
  highlightedSectionEl = target
  sectionHighlightTimer = setTimeout(() => {
    target.classList.remove('is-section-highlighted')
    if (highlightedSectionEl === target) highlightedSectionEl = null
  }, 2200)
}

function syncRouteTabAndSection() {
  if (route.path !== '/bag') return
  const rawSection = typeof route.query.section === 'string' ? route.query.section.trim() : ''
  const rawTab = typeof route.query.tab === 'string' ? route.query.tab.trim() : ''
  if (rawSection && PICKUP_SECTIONS.has(rawSection)) {
    activeTab.value = writePersistentTab(STORAGE_TAB_STORAGE_KEY, 'pickup', STORAGE_TABS, 'inbound')
    void nextTick(() => {
      focusBagSection(rawSection)
      if (route.path === '/bag' && route.query.section) {
        const nextQuery = { ...route.query, tab: 'pickup' }
        delete nextQuery.section
        void router.replace({ path: '/bag', query: nextQuery })
      }
    })
    return
  }
  if (STORAGE_TABS.includes(rawTab)) {
    activeTab.value = writePersistentTab(STORAGE_TAB_STORAGE_KEY, rawTab, STORAGE_TABS, 'inbound')
  }
}
const calibrationOptions = [
  { key: 'root', label: '文件夹外仓库' },
  { key: 'folder', label: '文件夹内仓库' }
]
const bagCorrectionIssue = computed(() => configurationIssueFromFailure({
  moduleId: CONFIGURATION_MODULES.bag,
  actionId: CONFIGURATION_ACTIONS.start,
  failureCode: bagStore.lastFailure.failureCode,
  configurationIssueId: bagStore.lastFailure.configurationIssueId,
  configurationIssues: bagStore.lastFailure.configurationIssues,
  message: bagStore.lastStopReason
}))
const stashPickupCorrectionIssue = computed(() => configurationIssueFromFailure({
  moduleId: CONFIGURATION_MODULES.stashPickup,
  actionId: CONFIGURATION_ACTIONS.start,
  failureCode: stashPickupStore.state.failureCode || stashPickupStore.state.code,
  configurationIssueId: stashPickupStore.state.configurationIssueId,
  message: stashPickupStore.state.reason
}))
const junfengCorrectionIssue = computed(() => configurationIssueFromFailure({
  moduleId: CONFIGURATION_MODULES.junfeng,
  actionId: CONFIGURATION_ACTIONS.start,
  failureCode: junfengStore.state.failureCode || junfengStore.state.code,
  configurationIssueId: junfengStore.state.configurationIssueId,
  message: junfengStore.state.reason
}))
const draftRule = ref({ field: 'name', keyword: '', matchMode: 'contains' })
const nativeColumns = Array.from({ length: INVENTORY_LAYOUT.nativeColumns }, (_value, index) => index)
const inventoryRows = Array.from({ length: INVENTORY_LAYOUT.rows }, (_value, index) => index)
const extraColumns = computed(() => {
  if (!bagStore.inventoryLayout.extraEnabled) return []
  const count = bagStore.inventoryLayout.extraColumns
  return Array.from({ length: count }, (_value, index) => index - count)
})
const excludedSlotKeys = computed(() => new Set(
  bagStore.inventoryLayout.excludedSlots.map((slot) => slotKey(slot.column, slot.row))
))

function handleStorageTabChange(tab) {
  activeTab.value = writePersistentTab(STORAGE_TAB_STORAGE_KEY, tab, STORAGE_TABS, 'inbound')
  if (route.path === '/bag' && (route.query.tab || route.query.section)) {
    const nextQuery = { ...route.query }
    delete nextQuery.section
    if (nextQuery.tab) nextQuery.tab = activeTab.value
    void router.replace({ path: '/bag', query: nextQuery })
  }
}

function openStashPickupCorrection() {
  const failedState = stashPickupStore.state
  openConfigurationCorrectionGuide({
    onComplete: () => {
      if (stashPickupStore.state !== failedState) return
      stashPickupStore.state = { ...failedState, reason: '', failureCode: '', configurationIssueId: '', configurationIssues: [] }
    },
    moduleId: CONFIGURATION_MODULES.stashPickup,
    actionId: CONFIGURATION_ACTIONS.start,
    title: '重新配置仓库取件',
    failure: {
      failureCode: stashPickupStore.state.failureCode || stashPickupStore.state.code,
      configurationIssueId: stashPickupStore.state.configurationIssueId,
      message: stashPickupStore.state.reason
    },
    collect: () => collectStashPickupConfigurationIssues({
      actionId: CONFIGURATION_ACTIONS.start,
      templates: interfaceStore.templates,
      calibration: interfaceStore.stashGridCalibration
    })
  })
}

function openBagCorrection() {
  const failedState = bagStore.lastFailure
  openConfigurationCorrectionGuide({
    onComplete: () => {
      if (bagStore.lastFailure === failedState) bagStore.setStopReason('')
    },
    moduleId: CONFIGURATION_MODULES.bag,
    actionId: CONFIGURATION_ACTIONS.start,
    title: '重新配置背包安全入库',
    failure: {
      failureCode: bagStore.lastFailure.failureCode,
      configurationIssueId: bagStore.lastFailure.configurationIssueId,
      configurationIssues: bagStore.lastFailure.configurationIssues,
      message: bagStore.lastStopReason
    },
    collect: () => collectBagConfigurationIssues({
      actionId: CONFIGURATION_ACTIONS.start,
      templates: interfaceStore.templates,
      inventory: settingsStore.inventory
    }),
    execute: async () => {
      if (!bagStore.moduleEnabled) return { success: true }
      if (bagStore.isDetecting) return { success: true }
      return retryBagDetectionAfterTemplateChange()
    }
  })
}

function openJunfengCorrection() {
  const failedState = junfengStore.state
  openConfigurationCorrectionGuide({
    onComplete: () => {
      if (junfengStore.state !== failedState) return
      junfengStore.state = { ...failedState, reason: '', failureCode: '', configurationIssueId: '', configurationIssues: [] }
    },
    moduleId: CONFIGURATION_MODULES.junfeng,
    actionId: CONFIGURATION_ACTIONS.start,
    title: '重新配置君锋镇取件',
    failure: {
      failureCode: junfengStore.state.failureCode || junfengStore.state.code,
      configurationIssueId: junfengStore.state.configurationIssueId,
      configurationIssues: junfengStore.state.configurationIssues,
      message: junfengStore.state.reason
    },
    collect: () => collectJunfengConfigurationIssues({
      actionId: CONFIGURATION_ACTIONS.start,
      templates: interfaceStore.templates,
      gridRegion: junfengStore.settings.gridRegion
    })
  })
}

function isAbnormalStop(reason) {
  return Boolean(reason) && !['user', 'user-stopped', 'completed', 'process-ended', 'no-candidates'].includes(reason)
}

const detectionStatus = computed(() => resolveBagDetectionStatus({
  enabled: bagStore.moduleEnabled,
  matched: bagStore.isStashMatched,
  detecting: bagStore.isDetecting,
  reloading: bagStore.isReloading,
  gameForeground: bagStore.isGameForeground,
  inventoryMatched: bagStore.isInventoryMatched,
  targetLabel: '仓库'
}))
const hasRunStats = computed(() => bagStore.stashStats.scannedSlots > 0)
const speedProfileSummaryText = computed(() => {
  const profile = bagStore.speedProfile
  if (!profile) return '尚未校准，首次自动入库后将自动学习本机安全极限速度'
  const parts = [`悬停基线 ${profile.stableMoveDelayMs}ms`]
  if (Number.isFinite(Number(profile.emaCopyMs))) parts.push(`剪贴板 ${profile.emaCopyMs}ms`)
  parts.push(`已校准 ${profile.sampleRuns} 轮`)
  return parts.join(' · ')
})
const isInventoryGridConfigured = computed(() => isConfiguredGrid(settingsStore.inventory))
const inventoryGridSummaryText = computed(() => {
  if (!isInventoryGridConfigured.value) return '未校准原生 12×5 背包'
  const { startPos, slotSize } = settingsStore.inventory
  return `首格 (${startPos.x}, ${startPos.y}) · 单格 ${slotSize.w}×${slotSize.h}`
})

function openInventoryGridRecalibration() {
  const configured = isInventoryGridConfigured.value
  return runWithConfigurationGuide({
    moduleId: CONFIGURATION_MODULES.bag,
    actionId: CONFIGURATION_ACTIONS.start,
    title: configured ? '重新校准背包网格' : '校准背包网格',
    continueLabel: '完成',
    closeOnly: true,
    completeSubtitle: '背包网格已更新，点击下方“完成”关闭弹窗即可生效。',
    focusIssueId: 'inventory.grid',
    forcedIssues: configured
      ? [suspectedInventoryGridIssue(CONFIGURATION_MODULES.bag, CONFIGURATION_ACTIONS.start)]
      : [],
    collect: () => collectInventoryGridConfigurationIssues({
      moduleId: CONFIGURATION_MODULES.bag,
      actionId: CONFIGURATION_ACTIONS.start,
      inventory: settingsStore.inventory
    }),
    onComplete: () => {
      if (bagCorrectionIssue.value?.id === 'inventory.grid') {
        bagStore.setStopReason('')
      }
      if (bagStore.moduleEnabled && !bagStore.isDetecting) {
        void retryBagDetectionAfterTemplateChange()
      }
      if (bestiaryStore.settings.enabled) {
        void bestiaryStore.sync().catch(() => {})
      }
    }
  })
}
const stashPickupStatus = computed(() => {
  const status = stashPickupStore.state.status
  if (status === 'running') return { type: 'warning', text: '正在取件' }
  if (stashPickupStore.state.reason === 'no-candidates') return { type: 'info', text: '没有高置信高亮物品' }
  if (status === 'completed') return { type: 'success', text: '已完成' }
  if (status === 'stopped') return { type: 'info', text: '已停止' }
  return { type: 'info', text: stashPickupStore.settings.enabled ? '等待启动' : '功能未启用' }
})
const stashPickupStopReason = computed(() => ({
  'game-not-foreground': '游戏不在前台，取件已停止',
  'interface-lost': '仓库或背包界面丢失，取件已停止',
  'uncertain-cells': '检测到模糊格，未执行自动点击',
  'transfer-unconfirmed': '无法确认物品已转移，已安全停止',
  user: '用户已停止取件',
  'no-candidates': '当前画面没有高置信高亮物品',
  completed: '高亮物品已取出'
}[stashPickupStore.state.reason] || `仓库取件已停止：${stashPickupStore.state.reason}`))
const junfengStatus = computed(() => {
  if (junfengStore.running) return { type: 'warning', text: '正在取出高亮' }
  if (junfengStore.state.reason === 'no-candidates') return { type: 'info', text: '没有高置信高亮物品' }
  if (junfengStore.state.status === 'completed') return { type: 'success', text: '已完成' }
  if (junfengStore.state.status === 'stopped') return { type: 'info', text: '已停止' }
  if (!junfengStore.settings.enabled) return { type: 'info', text: '功能未启用' }
  return { type: 'info', text: '等待奖励界面' }
})
const junfengStopReason = computed(() => ({
  'game-not-foreground': '游戏不在前台，取件已安全停止',
  'reward-interface-lost': '奖励界面已消失，取件已安全停止',
  'uncertain-cells': '检测到低置信候选，未执行自动点击',
  'transfer-unconfirmed': '转移未确认，已停止且未判断为背包已满',
  'no-candidates': '当前画面没有高置信高亮物品',
  completed: '高亮物品已取出',
  user: '用户已停止取件'
}[junfengStore.state.reason] || `君锋镇取件停止：${junfengStore.state.reason}`))
const bestiaryStatus = computed(() => {
  if (bestiaryStore.running) return { type: 'warning', text: '正在取出魔物' }
  if (!bestiaryStore.settings.enabled) return { type: 'info', text: '功能未启用' }
  if (bestiaryStore.state.status === 'completed') return { type: 'success', text: '已完成' }
  if (bestiaryStore.state.status === 'stopped') return { type: 'info', text: '已停止' }
  return { type: 'success', text: '等待猎魔笔记界面' }
})
const bestiaryStopReason = computed(() => formatBestiaryStopReason(bestiaryStore.state.reason))
const bestiaryStopAlertType = computed(() => (
  ['inventory-full', 'list-empty', 'completed'].includes(bestiaryStore.state.reason) ? 'success' : 'warning'
))

function isBestiaryNoticeStop(reason) {
  return Boolean(reason) && !['user', 'user-stopped', 'disabled', 'completed'].includes(reason)
}

async function handleModuleToggle(enabled) {
  try {
    await setBagModuleEnabled(enabled)
  } catch (error) {
    ElMessage.error(`操作失败：${error.message}`)
  }
}


async function toggleStashPickup(enabled) {
  try { await stashPickupStore.setEnabled(enabled) } catch (error) { ElMessage.error(error.message) }
}

async function previewStashPickup() {
  try { await stashPickupStore.runPreview() } catch (error) { ElMessage.error(error.message) }
}

async function toggleJunfeng(enabled) {
  try { await junfengStore.setEnabled(enabled) } catch (error) { ElMessage.error(error.message) }
}

async function toggleBestiary(enabled) {
  try {
    await bestiaryStore.setEnabled(enabled)
  } catch (error) {
    ElMessage.warning(error.message)
    if (error?.configurationIssueId === 'inventory.grid') {
      void openInventoryGridRecalibration()
    }
  }
}

async function setBestiaryDetectionMode(mode) {
  try {
    const result = await bestiaryStore.setDetectionMode(mode)
    if (result?.disabledForConfiguration) {
      ElMessage.warning(`${result.reason}（已自动暂停启用，完成配置后重新开启）`)
    }
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function syncBestiaryAfterConfigChange() {
  if (!bestiaryStore.settings.enabled) return
  try {
    await bestiaryStore.sync()
  } catch (error) {
    ElMessage.warning(error.message)
  }
}

async function pickBestiaryClickPoint() {
  if (pickingBestiaryPoint.value) return
  pickingBestiaryPoint.value = true
  try {
    const result = await electronApi.window.pickScreenCoordinate()
    if (!result || result.canceled) return
    if (result.success === false) throw new Error(result.error?.message || '坐标选取失败')
    await bestiaryStore.setCustomClickPoint({ x: result.x, y: result.y })
    ElMessage.success(`已设置魔物执行坐标 (${result.x}, ${result.y})`)
  } catch (error) {
    ElMessage.error(`获取坐标失败：${error.message}`)
  } finally {
    pickingBestiaryPoint.value = false
  }
}

async function updateBestiaryClickPoint(point) {
  try {
    await bestiaryStore.setCustomClickPoint(point)
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function resetBestiaryClickPoint() {
  try {
    await bestiaryStore.resetClickPointToDefault()
    ElMessage.success('已恢复默认执行位置（首张魔物卡片中心）')
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function resetPickupControlOverlayPosition() {
  try {
    await chaosRecipeStore.resetControlOverlayOffset()
    ElMessage.success('已恢复取件浮窗默认位置')
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function stopChaosRecipe() {
  try {
    await chaosRecipeStore.stopAutomation()
  } catch (error) {
    ElMessage.error(`停止商店配方失败：${error.message}`)
  }
}

async function resetBestiaryOverlayPosition() {
  try {
    await bestiaryStore.resetOverlayPosition()
    ElMessage.success('已恢复悬浮按钮默认位置')
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function calibrateJunfengGrid() {
  try { await junfengStore.calibrateGrid() } catch (error) { ElMessage.error(error.message) }
}

async function calibrateStashPickupGrid(key) {
  try { await stashPickupStore.calibrate(key) } catch (error) { ElMessage.error(error.message) }
}

function handleAutoLocateStashPickupGrid(key, payload) {
  if (!payload?.estimated) return
  interfaceStore.setStashGridCalibration(key, {
    left: payload.estimated.left,
    top: payload.estimated.top,
    right: payload.estimated.right,
    bottom: payload.estimated.bottom,
    scaleFactor: payload.scaleFactor || 1,
    capturedAt: new Date().toISOString()
  })
  ElMessage.success(`已保存${key === 'folder' ? '文件夹内' : '普通'}仓库网格校准`)
}

async function previewJunfeng() {
  try { await junfengStore.runPreview() } catch (error) { ElMessage.error(error.message) }
}




async function applyBagRuntimePatch(patch) {
  const result = await updateBagRuntimeConfig(patch)
  if (!result.success) ElMessage.error(result.error)
  return result.success
}

async function addBlacklistRule() {
  const keyword = draftRule.value.keyword.trim()
  if (!keyword) return ElMessage.warning('请输入黑名单关键词')
  const success = await applyBagRuntimePatch({ blacklist: [...bagStore.blacklist, {
    field: draftRule.value.field,
    keyword,
    matchMode: draftRule.value.matchMode,
    enabled: true
  }] })
  if (success) draftRule.value.keyword = ''
}

function toggleBlacklistRule(index, enabled) {
  return applyBagRuntimePatch({ blacklist: bagStore.blacklist.map((rule, ruleIndex) => (
    ruleIndex === index ? { ...rule, enabled: Boolean(enabled) } : rule
  )) })
}

function removeBlacklistRule(index) {
  return applyBagRuntimePatch({ blacklist: bagStore.blacklist.filter((_rule, ruleIndex) => ruleIndex !== index) })
}

function slotKey(column, row) {
  return `${column}:${row}`
}

function isSlotExcluded(column, row) {
  return excludedSlotKeys.value.has(slotKey(column, row))
}

function slotAriaLabel(column, row) {
  const region = column < 0 ? '额外背包' : '原生背包'
  const displayColumn = column < 0 ? column + bagStore.inventoryLayout.extraColumns + 1 : column + 1
  return `${region}第 ${displayColumn} 列第 ${row + 1} 行，${isSlotExcluded(column, row) ? '不执行入库' : '自动入库'}`
}

function setExtraInventoryEnabled(extraEnabled) {
  return applyBagRuntimePatch({ inventoryLayout: { ...bagStore.inventoryLayout, extraEnabled } })
}

function setForceUniqueStash(forceUniqueStash) {
  return applyBagRuntimePatch({ forceUniqueStash })
}

function setVisualOccupancyEnabled(visualOccupancyEnabled) {
  return applyBagRuntimePatch({ visualOccupancyEnabled })
}

const effectiveBagSpeedMode = computed(() => (settingsStore.timingMode === 'manual' ? 'fixed' : 'adaptive'))
const stashChannelStatus = computed(() => resolveBagStashChannelStatus({
  speedMode: effectiveBagSpeedMode.value,
  visualOccupancyEnabled: bagStore.visualOccupancyEnabled,
  forceUniqueStash: bagStore.forceUniqueStash,
  blacklist: bagStore.blacklist,
  statisticsCollectionActive: mapTrackerStore.stashCollectionActive
}))

function setSpeedMode(speedMode) {
  return applyBagRuntimePatch({
    speedMode,
    timingMode: speedMode === 'fixed' ? 'manual' : 'auto'
  })
}

async function handleResetSpeedProfile() {
  const result = await resetBagSpeedProfile()
  if (result?.success) {
    void settingsStore.refreshSpeedProfile()
    ElMessage.success('已重置本机速度画像')
  } else ElMessage.error(result?.error || '重置测速画像失败')
}

onMounted(() => {
  if (bagStore.speedMode !== effectiveBagSpeedMode.value) {
    bagStore.setSpeedMode(effectiveBagSpeedMode.value)
  }
  void refreshBagSpeedProfile()
  void settingsStore.refreshSpeedProfile()
  syncRouteTabAndSection()
})

onActivated(() => {
  syncRouteTabAndSection()
})

onDeactivated(() => {
  clearSectionHighlight()
})

onBeforeUnmount(() => {
  clearSectionHighlight()
})

watch(() => [route.path, route.query.tab, route.query.section], () => {
  syncRouteTabAndSection()
})

watch(effectiveBagSpeedMode, (mode) => {
  if (bagStore.speedMode !== mode) {
    bagStore.setSpeedMode(mode)
  }
})

watch(() => settingsStore.speedProfilesByOperation, (byOp) => {
  const bagProfile = byOp && typeof byOp === 'object' ? byOp.bag : null
  bagStore.setSpeedProfile(bagProfile ? { ...bagProfile } : null)
}, { deep: true })

watch(() => bagStore.isMatched, (matched) => {
  if (matched) void refreshBagSpeedProfile()
})

function setExtraInventoryColumns(extraColumns) {
  return applyBagRuntimePatch({ inventoryLayout: { ...bagStore.inventoryLayout, extraColumns } })
}

function toggleExcludedSlot(column, row) {
  const key = slotKey(column, row)
  const excludedSlots = bagStore.inventoryLayout.excludedSlots.filter((slot) => slotKey(slot.column, slot.row) !== key)
  if (excludedSlots.length === bagStore.inventoryLayout.excludedSlots.length) excludedSlots.push({ column, row })
  return applyBagRuntimePatch({ inventoryLayout: { ...bagStore.inventoryLayout, excludedSlots } }).then((ok) => {
    if (ok && bestiaryStore.settings.enabled) void bestiaryStore.sync().catch(() => {})
    return ok
  })
}

function clearExcludedSlots() {
  return applyBagRuntimePatch({ inventoryLayout: { ...bagStore.inventoryLayout, excludedSlots: [] } }).then((ok) => {
    if (ok && bestiaryStore.settings.enabled) void bestiaryStore.sync().catch(() => {})
    return ok
  })
}

async function stopPickup(store) {
  try {
    await store.stop()
  } catch (error) {
    ElMessage.error(`停止取件失败：${error.message}`)
  }
}

async function handleStopStash() {
  try {
    const result = await stopBagStash()
    if (!result?.success) throw new Error(result?.error?.message || result?.error || '未收到停止确认')
    ElMessage.info('已停止入库')
  } catch (error) {
    ElMessage.error(`停止入库失败：${error.message}`)
  }
}

</script>

<style scoped lang="less">
.running-tasks { display: flex; align-items: center; gap: 8px; }
.running-tasks .el-button + .el-button { margin-left: 0; }
.running-label { color: var(--text-secondary); font-size: 12px; }
@media (max-width: 900px) {
  .running-label { display: none; }
}
.section-header { margin: 0 0 var(--spacing-sm) var(--spacing-xs); }
.section-header--actions { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.calibration-actions { display: flex; align-items: center; gap: 8px; }
.configuration-correction-alert { width: 100%; display: flex; align-items: center; gap: 10px; }
.configuration-correction-alert :deep(.el-alert) { min-width: 0; flex: 1; }
.stash-pickup-actions + .configuration-correction-alert { margin-top: 12px; }
.section-title { margin: 0; font-size: var(--font-size-md); font-weight: 600; color: var(--text-primary); }
.section-card { margin-bottom: var(--spacing-lg); box-shadow: none; border: 1px solid var(--border-base); }
.module-summary-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; }
.module-summary-grid > .el-form-item { margin-bottom: 0; }
.module-summary-detail { grid-column: 1 / -1; }
.inbound-feature-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr)); gap: var(--spacing-lg); margin-bottom: var(--spacing-lg); }
.inbound-feature { display: flex; min-width: 0; flex-direction: column; }
.inbound-feature > .section-card { flex: 1; margin-bottom: 0; }
.inbound-feature-card :deep(.el-form-item:last-child) { margin-bottom: 12px; }
.inbound-config-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(480px, 100%), 1fr)); gap: var(--spacing-lg); margin-bottom: var(--spacing-lg); }
.inbound-config { container-type: inline-size; display: flex; min-width: 0; flex-direction: column; }
.inbound-config > .section-card { display: flex; flex: 1; flex-direction: column; margin-bottom: 0; }
.inbound-config > .section-card :deep(.el-card__body) { flex: 1; }
.blacklist-card :deep(.el-card__body) { display: flex; flex-direction: column; }
.blacklist-card :deep(.el-empty) { flex: 1; }
.inbound-config .rule-editor .el-input { min-width: 140px; }
@container (max-width: 540px) {
  .inbound-config .rule-editor { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; }
  .inbound-config .rule-editor > .el-select { width: 100% !important; }
  .inbound-config .rule-editor > .el-input { grid-column: 1 / 3; min-width: 0; }
  .inbound-config .rule-editor > .el-button { grid-column: 3; grid-row: 2; }
}
.pickup-feature-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(480px, 100%), 1fr)); gap: var(--spacing-lg); margin-bottom: var(--spacing-lg); }
.pickup-feature { display: flex; min-width: 0; flex-direction: column; }
.pickup-feature--full { grid-column: 1 / -1; }
.pickup-feature > .section-card { flex: 1; margin-bottom: 0; }
.bag-section-anchor { scroll-margin-top: 12px; border-radius: 10px; transition: box-shadow 0.25s ease, background-color 0.25s ease; }
.bag-section-anchor.is-section-highlighted > .section-card,
.bag-section-anchor.is-section-highlighted > :deep(.section-card),
.bag-section-anchor.is-section-highlighted.shared-configuration-list {
  box-shadow: 0 0 0 2px var(--el-color-primary);
}
.shared-calibration-caption { font-size: 12px; color: var(--text-secondary); }
.bestiary-settings { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 24px; }
.bestiary-settings--full { grid-column: 1 / -1; }
.bestiary-point-item { align-items: center; }
@media (max-width: 960px) {
  .bestiary-settings { grid-template-columns: 1fr; }
}
.label-with-help { display: inline-flex; align-items: center; gap: 6px; }
.help-icon { color: var(--text-secondary); cursor: help; }
.stats-row, .rule-editor { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.speed-profile-row, .inventory-grid-row { display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; }
.speed-profile-text, .inventory-grid-text { color: var(--text-secondary); font-size: 13px; }
.stash-channel-tag { height: auto; min-height: 24px; padding: 3px 9px; line-height: 1.5; white-space: normal; }
.inventory-grid-text.is-unconfigured { color: var(--warning-color, var(--el-color-warning)); }
@media (max-width: 820px) {
  .module-summary-grid { grid-template-columns: 1fr; }
}
.rule-editor { margin-top: 0; }
.rule-editor .el-input { flex: 1; min-width: 220px; }
.rule-table { margin-top: 16px; }
.stash-pickup-actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin: 12px 0 0; }
.stash-pickup-settings :deep(.el-form-item__content),
.junfeng-settings :deep(.el-form-item__content),
.bestiary-settings :deep(.el-form-item__content) { gap: 8px; }
.bestiary-prereq-alert { margin-bottom: 14px; }
.bestiary-inline-control,
.bestiary-point-row { display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; }
.bestiary-point-wrap { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; }
.bestiary-point-wrap > .bestiary-point-row { flex: 1 1 auto; min-width: 0; }
.bestiary-custom-template { margin-bottom: 14px; }
.shared-configuration-list { display: grid; gap: 12px; }
.stash-pickup-preview { display: grid; gap: 10px; margin-top: 12px; color: var(--text-secondary); }
.junfeng-preview { display: grid; gap: 10px; margin-top: 14px; }
.junfeng-preview__summary { color: var(--text-secondary); }
.shared-calibration { display: grid; gap: 8px; }
.calibration-thumbnail { display: block; width: 40px; height: 40px; object-fit: cover; border: 1px solid var(--border-base); border-radius: 4px; }
.calibration-pagination { justify-content: flex-end; margin-top: 8px; }
.inventory-layout-settings { display: flex; gap: 28px; flex-wrap: wrap; margin-top: 0; }
.inventory-layout-settings :deep(.el-form-item) { margin-bottom: 8px; }
.inventory-layout-scroll { overflow-x: auto; padding: 12px 2px; }
.inventory-layout { display: inline-flex; align-items: flex-end; min-width: max-content; }
.inventory-region { padding: 10px; border: 1px solid var(--border-base); border-radius: 8px; background: var(--bg-primary); }
.inventory-region--extra { margin-right: 8px; background: color-mix(in srgb, var(--primary-color) 7%, var(--bg-primary)); border-right: 2px solid var(--primary-color); }
.inventory-region--native { border-left: 2px solid var(--text-secondary); }
.inventory-region__label { margin-bottom: 8px; color: var(--text-secondary); font-size: 12px; font-weight: 600; text-align: center; }
.inventory-columns { display: flex; gap: 3px; }
.inventory-column { display: grid; grid-template-rows: repeat(5, 30px); gap: 3px; }
.inventory-slot { width: 30px; height: 30px; padding: 0; border: 1px solid var(--text-secondary); border-radius: 4px; background: var(--bg-primary); color: var(--danger-color); font-size: 22px; line-height: 1; cursor: pointer; }
.inventory-slot--extra { background: color-mix(in srgb, var(--primary-color) 5%, var(--bg-primary)); }
.inventory-slot:hover:not(:disabled) { border-color: var(--primary-color); box-shadow: 0 0 0 1px var(--primary-color); }
.inventory-slot.is-excluded { border-color: var(--danger-color); background: color-mix(in srgb, var(--danger-color) 14%, var(--bg-primary)); }
.inventory-slot:disabled { cursor: not-allowed; opacity: 0.72; }
.inventory-layout-footer { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-top: 14px; }
.inventory-legend { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; color: var(--text-secondary); font-size: 12px; }
.inventory-legend > span { display: inline-flex; align-items: center; gap: 6px; }
.legend-swatch { width: 16px; height: 16px; border: 1px solid var(--text-secondary); border-radius: 3px; background: var(--bg-primary); }
.legend-swatch.is-excluded { border-color: var(--danger-color); background: color-mix(in srgb, var(--danger-color) 14%, var(--bg-primary)); }
</style>
