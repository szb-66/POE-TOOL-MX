<template>
  <div class="mechanic-roller-tab" data-module="map-mechanic-roller">
    <!-- 1. 运行控制与热键 -->
    <el-card shadow="never" class="section-card roller-card">
      <template #header>
        <div class="module-header">
          <div class="module-title">
            <strong>地图玩法自动洗词</strong>
            <el-tooltip
              content="适用于保险箱、花园原始根须等无法 Ctrl+C 的地图内交互卡片：通过常驻 RapidOCR 识别词缀，自动鉴定并视觉点击卡片下方通货快捷图标循环洗词。"
              placement="top"
            >
              <el-icon class="module-help" tabindex="0" aria-label="查看玩法自动洗词说明"><QuestionFilled /></el-icon>
            </el-tooltip>
            <el-tag :type="statusTagType">{{ statusLabel }}</el-tag>
            <el-tag v-if="store.running || store.operations > 0" size="small" effect="plain" type="info">
              已操作 {{ store.operations }} / {{ store.maxOperations }} 次<template v-if="store.operations >= 2 && store.rollsPerSecond > 0"> · {{ store.rollsPerSecond.toFixed(1) }} 次/秒</template>
            </el-tag>
          </div>
          <div class="module-action">
            <label class="enabled-toggle" title="开启后启用全局快捷键并在后台常驻加载 RapidOCR 模型；关闭后注销热键并释放模型进程">
              <span class="enabled-toggle__label">启用功能（模型常驻）</span>
              <el-switch
                :model-value="store.enabled"
                :loading="togglingEnabled"
                :disabled="!inputEnabled && !store.enabled"
                @change="handleToggleEnabled"
              />
            </label>
            <el-button
              :loading="store.probing"
              :disabled="!inputEnabled || !store.enabled || store.running"
              @click="handleProbe"
            >
              单次识别测试
            </el-button>
            <el-button
              v-if="store.running"
              type="danger"
              @click="handleStop"
            >
              {{ store.status === 'starting' ? '取消初始化' : '停止洗词' }}
            </el-button>
            <el-button
              v-else
              type="primary"
              :disabled="!inputEnabled || !store.enabled"
              @click="handleStart"
            >
              开始洗词
            </el-button>
          </div>
        </div>
      </template>

      <div v-if="!store.enabled" class="status-banner">
        <el-alert
          type="info"
          title="玩法洗词当前已关闭：已停用洗词热键并释放后台识别模型。打开右上角开关或在首页启用后即可常驻就绪。"
          show-icon
          :closable="false"
        />
      </div>
      <div v-else-if="store.lastError" class="status-banner">
        <el-alert type="error" :title="store.lastError" show-icon :closable="false" />
      </div>
      <div v-else-if="store.status === 'starting'" class="status-banner">
        <el-alert
          type="info"
          title="正在初始化玩法洗词引擎…（首次加载 OCR 模型约需 2~3 秒，请保持鼠标停在目标卡片附近）"
          show-icon
          :closable="false"
        />
      </div>
      <div v-else-if="store.lastStopReason && !store.running" class="status-banner">
        <el-alert
          :type="stopBannerType"
          :title="stopBannerTitle"
          show-icon
          :closable="false"
        />
      </div>

      <div class="usage-strip">
        <span class="usage-step">1. 进图站到保险箱 / 花园根须旁</span>
        <span class="usage-arrow">→</span>
        <span class="usage-step">2. 鼠标移到卡片附近</span>
        <span class="usage-arrow">→</span>
        <span class="usage-step">3. 按启停热键自动鉴定并洗词（每次点击自动移开防遮挡，按 <kbd class="inline-kbd">{{ emergencyShortcut }}</kbd> 随时急停）</span>
      </div>

      <el-alert
        type="info"
        :closable="false"
        show-icon
        class="accuracy-tip-strip"
        aria-label="识别率优化提示"
      >
        <template #default>
          <div class="accuracy-tip-content">
            <strong class="accuracy-tip-title">识别率优化提示：</strong>建议在游戏设置中关闭
            <el-tag
              v-for="settingName in RECOMMENDED_DISABLED_GAME_SETTINGS"
              :key="settingName"
              size="small"
              effect="plain"
              class="accuracy-tip-chip"
            >{{ settingName }}</el-tag>，减少血条遮挡与画面抖动以提高识别准确率。
          </div>
        </template>
      </el-alert>

      <el-form label-width="110px" label-position="left" class="hotkey-form">
        <el-row :gutter="16">
          <el-col :xs="24" :md="12">
            <el-form-item label="洗词启停热键">
              <KeyCaptureInput
                :model-value="shortcuts.mechanicRollStart"
                placeholder="建议设置如 Alt+R 或 F6"
                @change="saveShortcut('mechanicRollStart', $event, '玩法洗词启停热键')"
              />
            </el-form-item>
          </el-col>
          <el-col :xs="24" :md="12">
            <el-form-item label="单次识别热键">
              <KeyCaptureInput
                :model-value="shortcuts.mechanicRollProbe"
                placeholder="可选：游戏内快速测试 OCR"
                @change="saveShortcut('mechanicRollProbe', $event, '玩法单次识别热键')"
              />
            </el-form-item>
          </el-col>
        </el-row>
      </el-form>
    </el-card>

    <!-- 2. 预设方案与策略 -->
    <el-card shadow="never" class="section-card roller-card">
      <template #header>
        <div class="module-header">
          <div class="module-title">
            <strong>预设方案与洗词策略</strong>
            <el-tag size="small" effect="plain">按服务器独立保存</el-tag>
          </div>
          <PresetBar
            class="preset-toolbar"
            size="small"
            select-width="200px"
            :model-value="store.config.activePresetId"
            :presets="store.config.presets"
            :disabled="store.running"
            show-duplicate
            :can-duplicate="Boolean(activePreset)"
            :can-rename="Boolean(activePreset)"
            :can-delete="store.config.presets.length > 1"
            @update:model-value="store.selectPreset($event)"
            @create="handleCreatePreset"
            @duplicate="handleDuplicatePreset"
            @rename="handleRenamePreset"
            @delete="handleDeletePreset"
          >
            <template #extra>
              <el-button size="small" plain :disabled="store.running" @click="handleImportBuiltinPresets">
                导入推荐预设
              </el-button>
            </template>
          </PresetBar>
        </div>
      </template>

      <div v-if="activePreset" class="strategy-section">
        <el-form label-width="110px" label-position="left">
          <el-form-item label="洗词策略">
            <div class="strategy-picker">
              <el-radio-group v-model="activePreset.strategy" :disabled="store.running" @change="store.persist()">
                <el-radio-button
                  v-for="item in MECHANIC_STRATEGIES"
                  :key="item.id"
                  :value="item.id"
                >
                  {{ item.label }}
                </el-radio-button>
              </el-radio-group>
              <span class="strategy-desc">
                未鉴定自动先点知识卷轴；{{ activeStrategyDescription }}；缺通货或已腐化立即停止。
              </span>
            </div>
          </el-form-item>

          <el-form-item v-if="activePreset.strategy === 'alteration'" label="智能增幅">
            <el-switch v-model="activePreset.smartAugment" :disabled="store.running" @change="store.persist()" />
            <span class="hint">蓝色卡片仅识别到 1 条词缀且通货栏存在增幅石时，自动先点增幅石补词</span>
          </el-form-item>

          <el-form-item label="达标后操作">
            <div class="post-match-grid">
              <div v-if="activePreset.strategy === 'alteration'" class="safety-item">
                <el-switch
                  v-model="activePreset.applyRegalOnMatch"
                  :disabled="store.running"
                  @change="store.persist()"
                />
                <span class="safety-label">补富豪石升黄</span>
                <el-tooltip content="可选（默认关闭）：蓝色卡片达标后自动点一次富豪石升级为稀有并立即停止；托盘无富豪石时按已达标停止并提示。" placement="top">
                  <el-icon class="module-help"><QuestionFilled /></el-icon>
                </el-tooltip>
              </div>
              <div class="safety-item">
                <el-switch
                  v-model="activePreset.applyVaalOnMatch"
                  :disabled="store.running"
                  @change="store.persist()"
                />
                <span class="safety-label">补瓦尔宝珠腐化</span>
                <el-tooltip content="可选（默认关闭）：词条达标且未腐化时自动点一次瓦尔宝珠收尾并立即停止；托盘无瓦尔宝珠时按已达标停止并提示。" placement="top">
                  <el-icon class="module-help"><QuestionFilled /></el-icon>
                </el-tooltip>
              </div>
              <div class="safety-item">
                <el-switch
                  v-model="activePreset.autoTriggerOnMatch"
                  :disabled="store.running"
                  @change="store.persist()"
                />
                <span class="safety-label">洗出后自动开启</span>
                <el-tooltip content="开启后，洗出目标词缀（若同时开启补富豪/补瓦尔则先完成收尾且词缀仍达标）后自动左键点击卡片正文（Body）区域直接开启保险箱或激活玩法。" placement="top">
                  <el-icon class="module-help"><QuestionFilled /></el-icon>
                </el-tooltip>
              </div>
              <span class="hint">默认关闭；收尾通货仅单次点击，开启自动开启会在最终确认达标后左键点击正文直接触发</span>
            </div>
          </el-form-item>

          <el-form-item label="安全保护">
            <div class="safety-grid">
              <div class="safety-item">
                <span class="safety-label">最大操作次数</span>
                <el-input-number
                  v-model="store.config.maxOperations"
                  :min="1"
                  :max="2000"
                  :step="10"
                  size="small"
                  :disabled="store.running"
                  @change="store.persist()"
                />
                <span class="unit">次</span>
              </div>
              <div class="safety-item">
                <el-switch
                  v-model="store.config.stopOnMouseMove"
                  :disabled="store.running"
                  @change="store.persist()"
                />
                <span class="safety-label">移动鼠标自动停止</span>
                <el-tooltip content="自动区分程序主动点击/停泊与用户手动晃动鼠标（超过灵敏度阈值即安全停止）。" placement="top">
                  <el-icon class="module-help"><QuestionFilled /></el-icon>
                </el-tooltip>
              </div>
              <div v-if="store.config.stopOnMouseMove" class="safety-item">
                <span class="safety-label">移鼠阈值</span>
                <el-input-number
                  v-model="store.config.mouseMoveThresholdPx"
                  :min="12"
                  :max="200"
                  :step="4"
                  size="small"
                  :disabled="store.running"
                  @change="store.persist()"
                />
                <span class="unit">px</span>
              </div>
              <div class="safety-item">
                <span class="safety-label">点击后等待</span>
                <el-input-number
                  v-model="store.config.afterClickDelayMs"
                  :min="80"
                  :max="1500"
                  :step="20"
                  size="small"
                  :disabled="store.running"
                  @change="store.persist()"
                />
                <span class="unit">毫秒</span>
              </div>
              <div class="safety-item">
                <el-switch
                  v-model="store.config.playSoundOnStop"
                  :disabled="store.running"
                  @change="store.persist()"
                />
                <span class="safety-label">停止提示音</span>
              </div>
            </div>
          </el-form-item>
        </el-form>
      </div>
    </el-card>

    <!-- 3. 词条匹配规则：多套目标词条组合（组合间 OR）+ 全局黑名单 -->
    <el-row v-if="activePreset" :gutter="16" class="rules-grid">
      <el-col :xs="24" :lg="15">
        <el-card shadow="never" class="section-card roller-card rules-card">
          <template #header>
            <div class="module-header">
              <div class="module-title">
                <strong>目标词条组合</strong>
                <el-tag size="small" type="success" effect="plain">
                  已启用 {{ enabledGroupCount }} / {{ activePreset.targetGroups.length }} 组
                </el-tag>
                <el-tag size="small" effect="plain" type="info">满足任一启用组合即达标</el-tag>
                <el-tooltip
                  content="自动跟随当前游戏客户端语言（含国际服汉化开关状态实时联动）；支持简中、繁中、英文任意互搜与跨语言等效匹配。"
                  placement="top"
                >
                  <el-tag size="small" effect="plain" type="warning" class="language-status-tag">
                    联想语言：{{ effectiveGameLanguageLabel }}
                  </el-tag>
                </el-tooltip>
              </div>
              <div class="module-action">
                <el-button
                  size="small"
                  type="primary"
                  plain
                  :icon="Plus"
                  :disabled="store.running"
                  @click="handleAddGroup"
                >
                  新建组合
                </el-button>
              </div>
            </div>
          </template>

          <div class="group-list">
            <div
              v-for="(group, gIndex) in activePreset.targetGroups"
              :key="group.id"
              class="target-group-box"
              :class="{ 'target-group-box--disabled': !group.enabled }"
            >
              <div class="target-group-header">
                <div class="target-group-left">
                  <el-switch
                    v-model="group.enabled"
                    size="small"
                    :disabled="store.running"
                    @change="store.persist()"
                  />
                  <el-input
                    v-model="group.name"
                    size="small"
                    class="group-name-input"
                    placeholder="组合名称"
                    :disabled="store.running"
                    @change="store.persist()"
                  />
                  <el-tag size="small" effect="plain" :type="enabledGroupRuleCount(group) > 0 ? 'success' : 'info'">
                    {{ enabledGroupRuleCount(group) }} 条有效
                  </el-tag>
                </div>

                <div class="target-group-right">
                  <el-select
                    v-model="group.matchMode"
                    size="small"
                    class="match-mode-select"
                    :disabled="store.running"
                    @change="store.persist()"
                  >
                    <el-option
                      v-for="mode in MECHANIC_MATCH_MODES"
                      :key="mode.id"
                      :label="mode.label"
                      :value="mode.id"
                    />
                  </el-select>
                  <div v-if="group.matchMode === 'at_least'" class="min-matches-box">
                    <span class="unit">N=</span>
                    <el-input-number
                      v-model="group.minMatches"
                      :min="1"
                      :max="Math.max(1, enabledGroupRuleCount(group))"
                      size="small"
                      :disabled="store.running"
                      @change="store.persist()"
                    />
                  </div>
                  <el-button
                    size="small"
                    plain
                    :icon="CopyDocument"
                    title="复制该组合"
                    :disabled="store.running"
                    @click="handleDuplicateGroup(group.id)"
                  >
                    复制
                  </el-button>
                  <el-button
                    :icon="Delete"
                    circle
                    size="small"
                    type="danger"
                    plain
                    title="删除该组合"
                    :disabled="store.running || activePreset.targetGroups.length <= 1"
                    @click="handleRemoveGroup(gIndex)"
                  />
                </div>
              </div>

              <div class="rule-list">
                <div v-for="(rule, rIndex) in group.rules" :key="rule.id" class="rule-row">
                  <el-switch v-model="rule.enabled" size="small" :disabled="store.running" @change="store.persist()" />
                  <el-autocomplete
                    v-model="rule.keyword"
                    size="small"
                    class="rule-keyword-input"
                    :title="rule.keyword"
                    :fetch-suggestions="fetchTargetSuggestions"
                    :trigger-on-focus="true"
                    :fit-input-width="false"
                    clearable
                    :disabled="store.running"
                    popper-class="mechanic-affix-suggestion-popper"
                    :placeholder="targetInputPlaceholder"
                    @select="handleSelectTargetSuggestion(rule, $event)"
                    @change="store.persist()"
                    @clear="store.persist()"
                  >
                    <template #default="{ item }">
                      <div class="mechanic-suggestion-item">
                        <div class="mechanic-suggestion-head">
                          <strong class="mechanic-suggestion-title">{{ item.displayTitle }}</strong>
                          <div class="mechanic-suggestion-badges">
                            <el-tag
                              size="small"
                              disable-transitions
                              :type="item.category === 'harvest_roots' ? 'success' : 'warning'"
                              effect="plain"
                            >
                              {{ item.categoryLabel }}
                            </el-tag>
                            <el-tag v-if="item.danger" size="small" disable-transitions type="danger" effect="dark">危险</el-tag>
                            <el-tag v-else size="small" disable-transitions type="info" effect="plain">{{ item.affixTypeLabel }}</el-tag>
                            <el-tag
                              v-if="showSubTag(item)"
                              size="small"
                              disable-transitions
                              type="info"
                              effect="plain"
                            >
                              {{ item.subTag }}
                            </el-tag>
                          </div>
                        </div>
                        <div v-if="item.showExampleLine" class="mechanic-suggestion-example">
                          <span class="mechanic-suggestion-example-text">{{ item.primaryExample }}</span>
                        </div>
                        <div v-if="item.crossLanguageMatched && (item.secondaryPattern || item.secondaryExample)" class="mechanic-suggestion-translation">
                          {{ item.language === 'en' ? '对应中文：' : '对应英文：' }}{{ item.secondaryPattern || item.secondaryExample }}
                        </div>
                      </div>
                    </template>
                  </el-autocomplete>
                  <el-select
                    v-model="rule.operator"
                    size="small"
                    class="rule-op-select"
                    :disabled="store.running"
                    @change="store.persist()"
                  >
                    <el-option
                      v-for="op in MECHANIC_NUMERIC_OPERATORS"
                      :key="op.id"
                      :label="op.label"
                      :value="op.id"
                    />
                  </el-select>
                  <el-input-number
                    v-if="rule.operator !== 'none'"
                    v-model="rule.value"
                    size="small"
                    :min="0"
                    :step="1"
                    class="rule-value-input"
                    :disabled="store.running"
                    @change="store.persist()"
                  />
                  <el-button
                    :icon="Delete"
                    circle
                    size="small"
                    :disabled="store.running"
                    @click="store.removeRuleFromGroup(group.id, rIndex)"
                  />
                </div>

                <div class="group-footer-row">
                  <el-button
                    size="small"
                    :icon="Plus"
                    :disabled="store.running"
                    @click="store.addRuleToGroup(group.id)"
                  >
                    添加词条
                  </el-button>
                </div>
              </div>
            </div>

            <div v-if="!store.validation.isValid" class="rule-actions-row">
              <span class="validation-hint">
                {{ store.validation.errors[0] }}
              </span>
            </div>
          </div>
        </el-card>
      </el-col>

      <el-col :xs="24" :lg="9">
        <el-card shadow="never" class="section-card roller-card rules-card">
          <template #header>
            <div class="module-header">
              <div class="module-title">
                <strong>黑名单（禁止词）</strong>
                <el-tag size="small" type="danger" effect="plain">
                  已启用 {{ enabledBlacklistCount }} 条
                </el-tag>
              </div>
            </div>
          </template>

          <p class="blacklist-tip">全局一票否决：即使命中了某套目标组合，只要出现任意一条已启用的禁止词仍会判不达标并继续重洗。</p>

          <div class="rule-list">
            <div v-for="(item, index) in activePreset.blacklist" :key="item.id" class="rule-row">
              <el-switch v-model="item.enabled" size="small" :disabled="store.running" @change="store.persist()" />
              <el-autocomplete
                v-model="item.keyword"
                size="small"
                class="rule-keyword-input"
                :title="item.keyword"
                :fetch-suggestions="fetchBlacklistSuggestions"
                :trigger-on-focus="true"
                :fit-input-width="false"
                clearable
                :disabled="store.running"
                popper-class="mechanic-affix-suggestion-popper mechanic-affix-suggestion-popper--blacklist"
                :placeholder="blacklistInputPlaceholder"
                @select="handleSelectBlacklistSuggestion(item, $event)"
                @change="store.persist()"
                @clear="store.persist()"
              >
                <template #default="{ item: suggestion }">
                  <div class="mechanic-suggestion-item">
                    <div class="mechanic-suggestion-head">
                      <strong class="mechanic-suggestion-title">{{ suggestion.displayTitle }}</strong>
                      <div class="mechanic-suggestion-badges">
                        <el-tag v-if="suggestion.danger" size="small" disable-transitions type="danger" effect="dark">危险</el-tag>
                        <el-tag
                          size="small"
                          disable-transitions
                          :type="suggestion.category === 'harvest_roots' ? 'success' : 'warning'"
                          effect="plain"
                        >
                          {{ suggestion.categoryLabel }}
                        </el-tag>
                        <el-tag v-if="!suggestion.danger" size="small" disable-transitions type="info" effect="plain">
                          {{ suggestion.affixTypeLabel }}
                        </el-tag>
                      </div>
                    </div>
                    <div v-if="suggestion.showExampleLine" class="mechanic-suggestion-example">
                      <span class="mechanic-suggestion-example-text">{{ suggestion.primaryExample }}</span>
                    </div>
                    <div v-if="suggestion.crossLanguageMatched && (suggestion.secondaryPattern || suggestion.secondaryExample)" class="mechanic-suggestion-translation">
                      {{ suggestion.language === 'en' ? '对应中文：' : '对应英文：' }}{{ suggestion.secondaryPattern || suggestion.secondaryExample }}
                    </div>
                  </div>
                </template>
              </el-autocomplete>
              <el-button
                :icon="Delete"
                circle
                size="small"
                :disabled="store.running"
                @click="store.removeBlacklistRule(index)"
              />
            </div>
            <div class="rule-actions-row">
              <el-button size="small" :icon="Plus" :disabled="store.running" @click="store.addBlacklistRule()">
                添加禁止词
              </el-button>
            </div>
          </div>
        </el-card>
      </el-col>
    </el-row>

    <!-- 4. 最近一次识别回显 -->
    <el-card shadow="never" class="section-card roller-card">
      <template #header>
        <div class="module-header">
          <div class="module-title">
            <strong>最近一次识别回显</strong>
            <el-tag v-if="obs?.found" size="small" :type="rarityTagType">
              {{ rarityLabel }}
            </el-tag>
            <el-tag v-if="obs?.unidentified" size="small" type="warning">未鉴定</el-tag>
            <el-tag v-if="obs?.corrupted" size="small" type="danger">已腐化</el-tag>
            <el-tag v-if="detectedLanguageLabel" size="small" effect="plain" type="info">
              正文：{{ detectedLanguageLabel }}
            </el-tag>
            <span v-if="obs?.metrics?.totalMs" class="metrics-text">
              耗时 {{ obs.metrics.totalMs }} ms（定位 {{ obs.metrics.locateMs }} / 通货 {{ obs.metrics.iconsMs }} / OCR {{ obs.metrics.ocrMs }}）
            </span>
          </div>
        </div>
      </template>

      <div v-if="!obs" class="empty-echo">
        尚未执行识别。可在游戏内将鼠标移到目标卡片附近，按「单次识别热键」或点击上方「单次识别测试」查看 OCR 实出词条与检出的通货图标。
      </div>
      <div v-else-if="!obs.found" class="empty-echo">
        最近一次未在游戏画面中检测到地图玩法卡片（请确认鼠标位于卡片附近、卡片未被遮挡且游戏处于前台）。
      </div>
      <div v-else class="echo-grid">
        <div class="echo-block">
          <div class="echo-label">标题与守卫信息（不计入词缀数）</div>
          <div class="echo-tags">
            <el-tag v-for="(line, i) in obs.titleLines" :key="`t-${i}`" effect="dark" :type="rarityTagType">
              {{ line }}
            </el-tag>
            <el-tag v-for="(line, i) in obs.guardLines" :key="`g-${i}`" effect="plain" type="info">
              {{ line }}
            </el-tag>
            <el-tag v-for="(line, i) in obs.statusLines" :key="`s-${i}`" effect="plain" type="danger">
              {{ line }}
            </el-tag>
          </div>
        </div>

        <div class="echo-block">
          <div class="echo-label">卡片下方可用通货</div>
          <div v-if="obs.currencies?.length" class="echo-tags">
            <el-tag v-for="cur in obs.currencies" :key="`${cur.key}-${cur.center?.x}`" type="warning" effect="plain">
              {{ cur.name || MECHANIC_CURRENCY_LABELS[cur.key] || cur.key }}
              （{{ Math.round((cur.confidence || 0) * 100) }}% · {{ cur.center?.x }}, {{ cur.center?.y }}）
            </el-tag>
          </div>
          <div v-else class="echo-muted">未检测到可用通货图标（背包可能无对应通货）</div>
        </div>

        <div class="echo-block echo-block--full">
          <div class="echo-label-row">
            <div class="echo-label echo-label--inline">
              识别到的词缀正文（共 {{ obs.affixLines?.length || 0 }} 条，点击文本可复制，或一键写入规则）
            </div>
            <div v-if="activePreset && obs.affixLines?.length" class="echo-quick-fill-bar">
              <template v-if="activePreset.targetGroups.length > 1">
                <span class="echo-target-label">写入组合</span>
                <el-select
                  v-model="selectedQuickFillGroupId"
                  size="small"
                  class="echo-group-select"
                  :disabled="store.running"
                >
                  <el-option
                    v-for="group in activePreset.targetGroups"
                    :key="group.id"
                    :label="group.enabled ? group.name : `${group.name}（已禁用）`"
                    :value="group.id"
                  />
                </el-select>
              </template>
              <span v-if="store.running" class="echo-running-lock">运行中已锁定写入</span>
            </div>
          </div>
          <div v-if="obs.affixLines?.length" class="affix-echo-list">
            <div
              v-for="(line, i) in obs.affixLines"
              :key="`a-${i}`"
              class="affix-echo-row"
              :class="{ 'affix-echo-row--locked': store.running }"
            >
              <button
                type="button"
                class="affix-echo-line"
                title="点击复制该行词缀文本"
                @click="copyAffixLine(line)"
              >
                <span class="affix-echo-text">{{ line }}</span>
                <span class="copy-hint">复制</span>
              </button>
              <div class="affix-echo-actions">
                <el-button
                  size="small"
                  type="primary"
                  plain
                  :disabled="store.running || !activePreset"
                  :title="store.running ? '自动洗词运行中，禁止修改规则' : '识别为完整词条并一键填入目标词条组合'"
                  @click="handleQuickFillTarget(line)"
                >
                  + 目标
                </el-button>
                <el-button
                  size="small"
                  type="danger"
                  plain
                  :disabled="store.running || !activePreset"
                  :title="store.running ? '自动洗词运行中，禁止修改规则' : '识别为完整词条并一键加入黑名单'"
                  @click="handleQuickFillBlacklist(line)"
                >
                  + 黑名单
                </el-button>
              </div>
            </div>
          </div>
          <div v-else class="echo-muted">当前无词缀正文（普通白色或未鉴定状态）</div>
        </div>

        <div v-if="store.lastDecision?.reason" class="echo-block echo-block--full">
          <div class="echo-label">策略决策结果</div>
          <div class="decision-line">
            <el-tag
              size="small"
              :type="store.lastDecision.stopCode === 'matched' || store.lastDecision.postMatchAction ? 'success' : store.lastDecision.stop ? 'warning' : 'primary'"
            >
              {{
                store.lastDecision.postMatchAction && store.lastDecision.action === 'click'
                  ? `达标收尾 · 点击 ${store.lastDecision.currencyName || store.lastDecision.currency}`
                  : store.lastDecision.action === 'click'
                    ? `点击 ${store.lastDecision.currencyName || store.lastDecision.currency}`
                    : (store.lastDecision.stopCode === 'matched'
                      ? (store.lastDecision.autoTriggerBody ? '达标自动开启' : '达标停止')
                      : '停止')
              }}
            </el-tag>
            <el-tag v-if="store.lastDecision.matchedGroupName" size="small" type="success" effect="plain">
              命中组合：{{ store.lastDecision.matchedGroupName }}
            </el-tag>
            <span>{{ store.lastDecision.reason }}</span>
          </div>
          <div v-if="store.lastDecision.matchedTargets?.length" class="decision-detail-tags">
            <span class="decision-detail-label">命中词条：</span>
            <el-tag
              v-for="(hit, idx) in store.lastDecision.matchedTargets"
              :key="`hit-${idx}`"
              size="small"
              type="success"
              effect="plain"
            >
              {{ hit.line || hit.keyword }}
            </el-tag>
          </div>
          <div v-if="store.lastDecision.matchedBlacklist?.length" class="decision-detail-tags">
            <span class="decision-detail-label">黑名单否决：</span>
            <el-tag
              v-for="(ban, idx) in store.lastDecision.matchedBlacklist"
              :key="`ban-${idx}`"
              size="small"
              type="danger"
              effect="plain"
            >
              {{ ban.keyword }}{{ ban.line ? `（${ban.line}）` : '' }}
            </el-tag>
          </div>
        </div>
      </div>
    </el-card>
  </div>
</template>

<script setup>
import { computed, onActivated, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { CopyDocument, Delete, Plus, QuestionFilled } from '@element-plus/icons-vue'
import PresetBar from '@/components/common/PresetBar.vue'
import {
  MECHANIC_CURRENCY_LABELS,
  MECHANIC_MATCH_MODES,
  MECHANIC_NUMERIC_OPERATORS,
  MECHANIC_RARITY_LABELS,
  MECHANIC_STRATEGIES
} from '../../../shared/mapMechanicRoller.js'
import KeyCaptureInput from '@/components/common/KeyCaptureInput.vue'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { useMapMechanicRollerStore } from '@/stores/mapMechanicRoller'
import { commitGlobalShortcut } from '@/utils/scriptService'
import {
  prewarmMapMechanicRoller,
  probeMapMechanicCard,
  setMapMechanicRollerEnabled,
  startMapMechanicRoller,
  stopMapMechanicRoller,
  syncMapMechanicRollerRuntime
} from '@/utils/mapMechanicRollerService'
import {
  appendOcrLineToBlacklist,
  appendOcrLineToTargetGroup,
  applyTargetSuggestionToRule,
  searchMechanicAffixSuggestions
} from '@/utils/mapMechanicAffixSuggestions'
import { useGameLanguage } from '@/utils/gameLanguageState'
import { electronApi } from '@/api/electron'
import { runWithConfigurationGuide } from '@/domains/configurationGuide/configurationGuideStore.js'
import {
  collectMechanicRollerConfigurationIssues,
  CONFIGURATION_ACTIONS,
  CONFIGURATION_MODULES
} from '@/domains/configurationGuide/configurationIssues.js'

const props = defineProps({
  inputEnabled: {
    type: Boolean,
    default: true
  }
})

const RECOMMENDED_DISABLED_GAME_SETTINGS = Object.freeze([
  '在友军头上显示生命条',
  '在敌军头上显示生命条',
  '屏幕晃动',
  '镜头转动效果'
])

const togglingEnabled = ref(false)

const settingsStore = useSettingsStore()
const store = useMapMechanicRollerStore()
const { effectiveGameLanguage, effectiveGameLanguageLabel } = useGameLanguage()

const shortcuts = computed(() => settingsStore.globalShortcuts)
const emergencyShortcut = computed(() => settingsStore.globalShortcuts.end || 'Alt+3')
const activePreset = computed(() => store.activePreset)
const obs = computed(() => store.lastObservation)
const selectedQuickFillGroupId = ref('')

const targetInputPlaceholder = computed(() => (
  effectiveGameLanguage.value === 'en'
    ? 'Search or type affix (EN / 简中 / 繁中, e.g. quantity, 生成率, firestorm)'
    : '搜索或输入词缀（支持简/繁/英互搜，如：生成率、数量、firestorm）'
))

const blacklistInputPlaceholder = computed(() => (
  effectiveGameLanguage.value === 'en'
    ? 'Search or type ban affix (e.g. corpses, 尸爆, freeze)'
    : '搜索或输入禁止词（支持简/繁/英互搜，如：尸爆、靈柩、firestorm）'
))

const detectedLanguageLabel = computed(() => {
  const lang = obs.value?.detectedLanguage
  if (lang === 'zh') return '中文'
  if (lang === 'en') return '英文'
  if (lang === 'mixed') return '中英混合'
  return ''
})

function pickDefaultQuickFillGroupId(preset) {
  const groups = preset?.targetGroups || []
  const firstEnabled = groups.find(group => group.enabled !== false)
  return (firstEnabled || groups[0])?.id || ''
}

watch(
  () => [activePreset.value?.id, (activePreset.value?.targetGroups || []).map(g => `${g.id}:${g.enabled}`).join(',')],
  () => {
    const groups = activePreset.value?.targetGroups || []
    if (!groups.some(group => group.id === selectedQuickFillGroupId.value)) {
      selectedQuickFillGroupId.value = pickDefaultQuickFillGroupId(activePreset.value)
    }
  },
  { immediate: true }
)

function showSubTag(item) {
  return Boolean(item?.subTag && !['通用', '全箱通用', '神圣植物', '陷阱前缀', '守卫前缀'].includes(item.subTag))
}

function fetchTargetSuggestions(query, callback) {
  callback(searchMechanicAffixSuggestions(query, {
    mode: 'target',
    language: effectiveGameLanguage.value,
    preset: activePreset.value,
    limit: 30
  }))
}

function fetchBlacklistSuggestions(query, callback) {
  callback(searchMechanicAffixSuggestions(query, {
    mode: 'blacklist',
    language: effectiveGameLanguage.value,
    preset: activePreset.value,
    limit: 30
  }))
}

function handleSelectTargetSuggestion(rule, suggestion) {
  if (!rule || !suggestion) return
  const next = applyTargetSuggestionToRule(rule, suggestion)
  rule.keyword = next.keyword
  rule.operator = next.operator
  rule.value = next.value
  store.persist()
}

function handleSelectBlacklistSuggestion(item, suggestion) {
  if (!item || !suggestion) return
  item.keyword = String(suggestion.value ?? suggestion.keyword ?? '').trim()
  store.persist()
}

function handleQuickFillTarget(line) {
  const res = appendOcrLineToTargetGroup(activePreset.value, line, {
    groupId: selectedQuickFillGroupId.value,
    running: store.running,
    language: effectiveGameLanguage.value
  })
  if (res.ok) {
    store.persist()
    const numSuffix = res.operator !== 'none' ? ` ${res.operator} ${res.value}` : ''
    ElMessage.success(`已填入「${res.groupName}」：${res.keyword}${numSuffix}`)
  } else if (res.duplicate) {
    ElMessage.info(res.message)
  } else if (res.message) {
    ElMessage.warning(res.message)
  }
}

function handleQuickFillBlacklist(line) {
  const res = appendOcrLineToBlacklist(activePreset.value, line, {
    running: store.running,
    language: effectiveGameLanguage.value
  })
  if (res.ok) {
    store.persist()
    ElMessage.success(`已加入黑名单：${res.keyword}`)
  } else if (res.duplicate) {
    ElMessage.info(res.message)
  } else if (res.message) {
    ElMessage.warning(res.message)
  }
}

const activeStrategyDescription = computed(() => {
  const found = MECHANIC_STRATEGIES.find(item => item.id === activePreset.value?.strategy)
  return found?.description || ''
})

function enabledGroupRuleCount(group) {
  return (group?.rules || []).filter(item => item.enabled && String(item.keyword || '').trim()).length
}

const enabledGroupCount = computed(() => (
  (activePreset.value?.targetGroups || []).filter(group => group.enabled && enabledGroupRuleCount(group) > 0).length
))

const enabledBlacklistCount = computed(() => (
  (activePreset.value?.blacklist || []).filter(item => item.enabled && String(item.keyword || '').trim()).length
))

const statusLabel = computed(() => {
  if (!store.enabled) return '已关闭'
  if (store.status === 'starting') return '正在初始化引擎…'
  if (store.status === 'running') return '自动洗词中'
  if (store.status === 'stopping') return '正在停止'
  if (store.workerReady) return '模型已常驻'
  if (store.workerWarming) return '模型加载中…'
  return '已启用 · 待命'
})

function ensureEnabledPrewarm() {
  void syncMapMechanicRollerRuntime()
  if (store.enabled && props.inputEnabled && !store.workerReady) {
    void prewarmMapMechanicRoller({ primeOverlay: true, prewarmWorker: true })
  }
}

onMounted(ensureEnabledPrewarm)
onActivated(ensureEnabledPrewarm)

const statusTagType = computed(() => {
  if (!store.enabled) return 'info'
  if (store.status === 'running' || store.workerReady) return 'success'
  if (store.status === 'starting' || store.status === 'stopping' || store.workerWarming) return 'warning'
  return 'primary'
})

const stopBannerType = computed(() => {
  if (store.lastStopCode === 'matched') return 'success'
  if (['missing_currency', 'corrupted', 'unique_card', 'max_operations', 'stagnant', 'card_lost', 'poe2_blocked'].includes(store.lastStopCode)) {
    return 'warning'
  }
  return 'info'
})

const stopBannerTitle = computed(() => {
  const opsText = store.operations > 0 ? `（共操作 ${store.operations} 次）` : ''
  return `${store.lastStopReason}${opsText}`
})

const rarityLabel = computed(() => MECHANIC_RARITY_LABELS[obs.value?.rarity] || obs.value?.rarity || '未知')
const rarityTagType = computed(() => {
  const rarity = obs.value?.rarity
  if (rarity === 'rare') return 'warning'
  if (rarity === 'magic') return 'primary'
  if (rarity === 'unique') return 'danger'
  return 'info'
})

async function handleToggleEnabled(nextValue) {
  if (togglingEnabled.value) return
  const enable = Boolean(nextValue)
  if (enable) {
    const check = collectMechanicRollerConfigurationIssues({
      actionId: CONFIGURATION_ACTIONS.enable,
      shortcut: settingsStore.globalShortcuts.mechanicRollStart
    })
    if (!check.ok) {
      runWithConfigurationGuide({
        moduleId: CONFIGURATION_MODULES.mechanicRoller,
        actionId: CONFIGURATION_ACTIONS.enable,
        title: '完成玩法洗词快捷键配置',
        continueLabel: '完成并启用',
        closeOnly: true,
        completeSubtitle: () => {
          const key = settingsStore.globalShortcuts.mechanicRollStart || '启停热键'
          return `配置已完成，启用后可在游戏内鼠标悬停玩法卡片按 ${key} 开始洗词，或点击「单次识别测试」检验 OCR 效果。`
        },
        collect: () => collectMechanicRollerConfigurationIssues({
          actionId: CONFIGURATION_ACTIONS.enable,
          shortcut: settingsStore.globalShortcuts.mechanicRollStart
        }),
        onComplete: async () => {
          togglingEnabled.value = true
          try {
            await setMapMechanicRollerEnabled(true)
          } finally {
            togglingEnabled.value = false
          }
        }
      })
      return
    }
  }
  togglingEnabled.value = true
  try {
    await setMapMechanicRollerEnabled(enable)
  } finally {
    togglingEnabled.value = false
  }
}

async function handleStart() {
  const check = collectMechanicRollerConfigurationIssues({
    actionId: CONFIGURATION_ACTIONS.start,
    shortcut: settingsStore.globalShortcuts.mechanicRollStart
  })
  if (!check.ok) {
    runWithConfigurationGuide({
      moduleId: CONFIGURATION_MODULES.mechanicRoller,
      actionId: CONFIGURATION_ACTIONS.start,
      title: '完成玩法洗词快捷键配置',
      continueLabel: '完成',
      closeOnly: true,
      completeSubtitle: () => {
        const key = settingsStore.globalShortcuts.mechanicRollStart || '启停热键'
        return `热键已就绪，回到游戏将鼠标移到目标卡片附近按 ${key} 即可开始自动洗词（也可先点击「单次识别测试」）。`
      },
      collect: () => collectMechanicRollerConfigurationIssues({
        actionId: CONFIGURATION_ACTIONS.start,
        shortcut: settingsStore.globalShortcuts.mechanicRollStart
      })
    })
    return
  }
  await startMapMechanicRoller()
}

async function handleStop() {
  await stopMapMechanicRoller()
}

async function handleProbe() {
  await probeMapMechanicCard()
}

async function saveShortcut(key, value, label) {
  try {
    const saved = await commitGlobalShortcut(key, value)
    ElMessage.success(saved ? `${label}已更新` : `${label}已清空`)
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function handleCreatePreset() {
  try {
    const { value } = await ElMessageBox.prompt('请输入新洗词方案名称', '新建洗词方案', {
      confirmButtonText: '创建',
      cancelButtonText: '取消',
      inputPlaceholder: '例如：T17 强盗保险箱 / 花园根须'
    })
    store.createPreset(value)
    ElMessage.success('已创建新方案')
  } catch {
    // 用户取消
  }
}

function handleDuplicatePreset() {
  if (!activePreset.value) return
  store.duplicatePreset(activePreset.value.id)
  ElMessage.success('已复制当前方案')
}

async function handleRenamePreset() {
  if (!activePreset.value) return
  try {
    const { value } = await ElMessageBox.prompt('请输入新的方案名称', '重命名方案', {
      confirmButtonText: '保存',
      cancelButtonText: '取消',
      inputValue: activePreset.value.name
    })
    if (store.renamePreset(activePreset.value.id, value)) {
      ElMessage.success('方案名称已更新')
    }
  } catch {
    // 用户取消
  }
}

async function handleDeletePreset() {
  if (!activePreset.value || store.config.presets.length <= 1) return
  try {
    await ElMessageBox.confirm(`确认删除方案「${activePreset.value.name}」吗？`, '删除方案', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning'
    })
    store.deletePreset(activePreset.value.id)
    ElMessage.success('已删除方案')
  } catch {
    // 用户取消
  }
}

function handleImportBuiltinPresets() {
  const result = store.importBuiltinPresets(effectiveGameLanguage.value)
  if (result.addedCount > 0) {
    ElMessage.success(`已导入 ${result.addedCount} 套推荐方案：${result.added.map(p => p.name).join('、')}`)
  } else {
    ElMessage.info('当前已包含全部内置推荐方案')
  }
}

function handleAddGroup() {
  store.addTargetGroup()
}

function handleDuplicateGroup(groupId) {
  if (store.duplicateTargetGroup(groupId)) {
    ElMessage.success('已复制目标词条组合')
  }
}

function handleRemoveGroup(groupIndex) {
  if (store.removeTargetGroup(groupIndex)) {
    ElMessage.success('已删除目标词条组合')
  }
}

async function copyAffixLine(line) {
  try {
    if (electronApi.clipboard?.writeText) {
      await electronApi.clipboard.writeText(line)
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(line)
    }
    ElMessage.success('已复制词缀文本')
  } catch {
    ElMessage.warning('复制失败，请手动选中复制')
  }
}
</script>

<style scoped lang="less">
.mechanic-roller-tab {
  display: flex;
  flex-direction: column;
}

.section-card {
  margin-bottom: 16px;
}

.module-header,
.module-title,
.module-action,
.preset-toolbar,
.match-mode-controls,
.min-matches-box {
  display: flex;
  align-items: center;
}

.module-header {
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  width: 100%;
}

.module-title {
  min-width: 0;
  flex-wrap: wrap;
  gap: 8px;
}

.module-action {
  gap: 8px;
  flex-wrap: wrap;
  margin-left: auto;
}

.enabled-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  border: 1px solid var(--border-base);
  border-radius: 6px;
  background: var(--surface-2, var(--el-fill-color-light));
  cursor: pointer;
}

.enabled-toggle__label {
  font-size: 12px;
  color: var(--text-primary);
  white-space: nowrap;
}

.module-help {
  color: var(--text-secondary);
  cursor: help;
  outline: none;
}

.status-banner {
  margin-bottom: 12px;
}

.usage-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--border-lighter, var(--border-base));
  background: var(--surface-2, var(--el-fill-color-light));
  font-size: 12px;
  color: var(--text-regular);
  line-height: 1.5;
}

.accuracy-tip-strip {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 14px;
  padding: 9px 12px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--brand-color, #C5A46D) 30%, var(--border-base));
  background: color-mix(in srgb, var(--brand-color, #C5A46D) 8%, var(--surface-2, var(--el-fill-color-light)));
  font-size: 12px;
  color: var(--text-regular);
  line-height: 1.75;
}

.accuracy-tip-icon {
  margin-top: 3px;
  font-size: 15px;
  color: var(--brand-color, var(--el-color-warning));
  flex-shrink: 0;
}

.accuracy-tip-content {
  flex: 1;
  min-width: 0;
}

.accuracy-tip-title {
  font-weight: 600;
  color: var(--theme-selected-text, var(--brand-color));
}

.accuracy-tip-chip {
  display: inline-flex;
  align-items: center;
  margin: 1px 3px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--brand-color, #C5A46D) 42%, var(--border-base));
  background: color-mix(in srgb, var(--brand-color, #C5A46D) 14%, var(--bg-primary, transparent));
  color: var(--theme-selected-text, var(--text-primary));
  font-size: 12px;
  font-weight: 500;
  line-height: 1.55;
  white-space: nowrap;

  &:last-of-type {
    margin-right: 1px;
  }
}

.usage-arrow {
  color: var(--brand-color);
  font-weight: 600;
}

.inline-kbd {
  padding: 1px 5px;
  border: 1px solid var(--border-base);
  border-radius: 3px;
  background: var(--bg-primary, transparent);
  font-family: var(--font-numeric, Consolas, monospace);
  font-size: 11px;
  color: var(--text-primary);
}

.hotkey-form :deep(.el-form-item) {
  margin-bottom: 6px;
}

.preset-toolbar {
  gap: 8px;
  flex-wrap: wrap;
  margin-left: auto;
}

.preset-select {
  width: 210px;
}

.strategy-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.strategy-desc {
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.45;
}

.safety-grid,
.post-match-grid {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 18px;
}

.safety-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.safety-label {
  font-size: 13px;
  color: var(--text-primary);
}

.rules-grid > .el-col {
  display: flex;
}

.rules-card {
  width: 100%;
}

.group-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.target-group-box {
  padding: 12px;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--el-fill-color-light));
  transition: opacity .15s ease, border-color .15s ease;
}

.target-group-box--disabled {
  opacity: 0.62;
}

.target-group-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
  padding-bottom: 10px;
  border-bottom: 1px dashed var(--border-lighter, var(--border-base));
}

.target-group-left,
.target-group-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.target-group-right {
  margin-left: auto;
}

.group-name-input {
  width: 156px;
}

.match-mode-select {
  width: 144px;
}

.min-matches-box {
  gap: 4px;
}

.min-matches-box :deep(.el-input-number) {
  width: 88px;
}

.rule-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rule-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
}

.rule-keyword-input {
  flex: 1;
  min-width: 130px;
}

.rule-row :deep(.el-autocomplete) {
  flex: 1;
  min-width: 130px;
}

.rule-op-select {
  width: 98px;
  flex-shrink: 0;
}

.rule-value-input {
  width: 102px;
  flex-shrink: 0;
}

.group-footer-row {
  display: flex;
  align-items: center;
  padding-top: 2px;
}

.rule-actions-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 2px;
}

.decision-detail-tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.decision-detail-label {
  font-size: 12px;
  color: var(--text-secondary);
}

.validation-hint {
  font-size: 12px;
  color: var(--el-color-warning);
}

.blacklist-tip {
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--text-secondary);
}

.metrics-text {
  font-size: 12px;
  color: var(--text-secondary);
}

.empty-echo {
  padding: 14px 12px;
  border-radius: 6px;
  background: var(--surface-2, var(--el-fill-color-light));
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.5;
}

.echo-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.echo-block {
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--border-lighter, var(--border-base));
  background: var(--surface-2, var(--el-fill-color-light));
  min-width: 0;
}

.echo-block--full {
  grid-column: 1 / -1;
}

.echo-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  margin-bottom: 8px;
}

.echo-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.echo-label--inline {
  margin-bottom: 0;
}

.echo-quick-fill-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.echo-target-label {
  font-size: 12px;
  color: var(--text-secondary);
}

.echo-group-select {
  width: 168px;
}

.echo-running-lock {
  font-size: 11px;
  color: var(--el-color-warning);
}

.echo-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.echo-muted {
  font-size: 12px;
  color: var(--text-secondary);
}

.affix-echo-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.affix-echo-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.affix-echo-row--locked .affix-echo-actions {
  opacity: 0.65;
}

.affix-echo-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex: 1;
  min-width: 0;
  padding: 6px 10px;
  border: 1px solid var(--border-lighter, var(--border-base));
  border-radius: 5px;
  background: var(--bg-primary, transparent);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition: border-color .15s ease, background-color .15s ease;

  &:hover {
    border-color: var(--brand-color);
    background: var(--surface-hover, rgba(255, 255, 255, .05));
  }
}

.affix-echo-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.affix-echo-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.copy-hint {
  font-size: 11px;
  color: var(--brand-color);
  flex-shrink: 0;
}

.decision-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--text-primary);
}

.hint,
.unit {
  margin-left: 6px;
  color: var(--text-secondary);
  font-size: 12px;
}

@media (max-width: 900px) {
  .echo-grid {
    grid-template-columns: 1fr;
  }

  .rule-row {
    flex-wrap: wrap;
  }

  .affix-echo-row {
    flex-wrap: wrap;
  }
}

:global(.el-popper.el-autocomplete__popper.mechanic-affix-suggestion-popper) {
  min-width: min(460px, 90vw);
  max-width: min(600px, 92vw);
  width: auto;
  border: 1px solid var(--border-base);
  background: var(--surface-2, var(--el-bg-color-overlay));
  box-shadow: var(--el-box-shadow);
  overflow: hidden;
}

:global(.el-popper.el-autocomplete__popper.mechanic-affix-suggestion-popper .el-autocomplete-suggestion) {
  width: 100%;
  min-width: min(460px, 90vw);
  max-width: min(600px, 92vw);
  box-sizing: border-box;
}

:global(.el-popper.el-autocomplete__popper.mechanic-affix-suggestion-popper .el-autocomplete-suggestion__wrap) {
  max-height: min(380px, 56vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: 4px 0;
  box-sizing: border-box;
}

:global(.el-popper.el-autocomplete__popper.mechanic-affix-suggestion-popper .el-autocomplete-suggestion__list) {
  width: 100%;
  box-sizing: border-box;
}

:global(.el-popper.el-autocomplete__popper.mechanic-affix-suggestion-popper .el-autocomplete-suggestion li) {
  height: auto;
  min-height: 54px;
  padding: 8px 12px;
  border-left: 3px solid transparent;
  line-height: 1.4;
  white-space: normal;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

:global(.el-popper.el-autocomplete__popper.mechanic-affix-suggestion-popper .el-autocomplete-suggestion li:hover),
:global(.el-popper.el-autocomplete__popper.mechanic-affix-suggestion-popper .el-autocomplete-suggestion li.highlighted) {
  border-left-color: var(--brand-color, var(--el-color-primary));
  background-color: color-mix(in srgb, var(--brand-color, var(--el-color-primary)) 14%, var(--surface-2, var(--el-bg-color-overlay)));
}

:global(.el-popper.el-autocomplete__popper.mechanic-affix-suggestion-popper--blacklist .el-autocomplete-suggestion li:hover),
:global(.el-popper.el-autocomplete__popper.mechanic-affix-suggestion-popper--blacklist .el-autocomplete-suggestion li.highlighted) {
  border-left-color: var(--el-color-danger);
  background-color: color-mix(in srgb, var(--el-color-danger) 14%, var(--surface-2, var(--el-bg-color-overlay)));
}

:global(.mechanic-affix-suggestion-popper .mechanic-suggestion-item) {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  min-width: 0;
}

:global(.mechanic-affix-suggestion-popper .mechanic-suggestion-head) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

:global(.mechanic-affix-suggestion-popper .mechanic-suggestion-title) {
  flex: 1;
  min-width: 0;
  white-space: normal;
  word-break: break-word;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

:global(.mechanic-affix-suggestion-popper .mechanic-suggestion-badges) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

:global(.mechanic-affix-suggestion-popper .mechanic-suggestion-example) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
  color: var(--text-secondary);
}

:global(.mechanic-affix-suggestion-popper .mechanic-suggestion-example-text) {
  flex: 1;
  min-width: 0;
  white-space: normal;
  word-break: break-word;
}

:global(.mechanic-affix-suggestion-popper .mechanic-suggestion-translation) {
  white-space: normal;
  word-break: break-word;
  font-size: 11px;
  color: var(--brand-color, var(--el-color-primary));
  opacity: 0.88;
}
</style>
