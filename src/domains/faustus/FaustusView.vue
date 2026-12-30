<template>
  <PrimaryPageShell
    :tabs="pageTabs"
    v-model:active-tab="store.activeTab"
    class="faustus-page"
  >
    <template #toolbar>
      <template v-if="store.activeTab === 'reprice'">
        <div class="run-controls">
          <el-tag size="small" :type="store.running ? 'warning' : 'info'">{{ statusLabel }}</el-tag>
          <span v-if="store.state.total" class="muted">进度：{{ store.state.processed || 0 }} / {{ store.state.total }}</span>
        </div>
        <div class="run-controls">
          <span class="emergency-stop-hint">紧急停止请使用全局快捷键 <kbd>{{ emergencyStopShortcut }}</kbd></span>
          <el-tooltip :content="startBlockedReason" :disabled="!startBlockedReason" placement="bottom-end">
            <span :tabindex="startBlockedReason ? 0 : -1">
              <el-button type="primary" :loading="store.busy" :disabled="Boolean(startBlockedReason)" @click="runAction(store.start)">开始执行</el-button>
            </span>
          </el-tooltip>
        </div>
      </template>
      <template v-else>
        <div class="run-controls">
          <el-tag size="small" :type="store.batchListingRunning ? 'warning' : 'info'">{{ batchStatusLabel }}</el-tag>
          <span v-if="store.batchListingState.total && store.batchListingRunning" class="muted">
            进度：{{ store.batchListingState.processed || 0 }} / {{ store.batchListingState.total }}
          </span>
        </div>
        <div class="run-controls">
          <span class="emergency-stop-hint">紧急停止请使用全局快捷键 <kbd>{{ emergencyStopShortcut }}</kbd></span>
        </div>
      </template>
    </template>

    <template v-if="store.activeTab === 'reprice'">
    <div class="run-guide">
      <span v-if="startBlockedReason && !store.running" class="start-blocked-reason">{{ startBlockedReason }}</span>
      <span>开始前请打开浮士德市集目标页。不会寻找 NPC、切换页签或自动重试提交。</span>
    </div>
    <el-alert
      v-if="lastRunFailureNotice"
      class="validation-alert"
      :type="store.state.status === 'failed' ? 'error' : 'warning'"
      :closable="false"
      show-icon
      :title="lastRunFailureNotice"
    />

        <el-row class="app-grid content-grid" :gutter="16">
          <el-col :xs="24" :lg="9">
            <el-card shadow="never">
              <template #header>
                <div class="config-card-title">
                  <strong>基础配置</strong>
                  <span>2 项必填 · 2 项可选</span>
                </div>
              </template>
              <div class="config-flow">
                <section class="config-step">
                  <div class="config-step__index">01</div>
                  <div class="config-step__body">
                    <div class="config-step__heading">
                      <div>
                        <span class="config-step__eyebrow">换算基准</span>
                        <h3>神圣石兑混沌石</h3>
                      </div>
                      <span class="config-step__required">必填</span>
                    </div>
                    <p class="muted">用于统一换算低价取出阈值、跨单位分段边界与最终售价。</p>
                    <el-form class="exchange-form" label-position="top">
                      <el-form-item :error="fieldError('chaosPerDivine')">
                        <el-input v-model="store.config.chaosPerDivine" aria-label="神圣石兑混沌石" :disabled="store.running" placeholder="例如 200" @change="commitChaosPerDivine">
                          <template #prepend>1 神圣石 =</template><template #append>混沌石</template>
                        </el-input>
                      </el-form-item>
                    </el-form>
                    <div class="dc-rate-auto">
                      <div class="dc-rate-auto__controls">
                        <el-select
                          v-if="store.isInternational"
                          :model-value="selectedDcRateLeague"
                          class="dc-rate-auto__league"
                          size="small"
                          placeholder="自动识别国际服赛季"
                          :disabled="store.running || store.dcRate.loading"
                          @change="onSelectDcRateLeague"
                        >
                          <el-option v-for="item in dcRateLeagueOptions" :key="item.id" :label="item.name" :value="item.id" />
                        </el-select>
                        <el-button
                          size="small"
                          :loading="store.dcRate.loading"
                          :disabled="store.running || (!store.isInternational && isCnIsolatedLeague)"
                          @click="refreshDcRate"
                        >刷新比例</el-button>
                        <span v-if="!store.isInternational && isCnIsolatedLeague" class="dc-rate-auto__meta">
                          {{ cnIsolatedLeagueHint }}
                        </span>
                      </div>
                      <div v-if="store.dcRate.error && (store.isInternational || !isCnIsolatedLeague)" class="dc-rate-auto__meta dc-rate-auto__meta--error">
                        {{ store.dcRate.error }}
                      </div>
                      <div v-else-if="store.dcRate.latestValue && (store.isInternational || !isCnIsolatedLeague)" class="dc-rate-auto__meta">
                        <span>{{ dcRateSourceLabel }}（{{ store.dcRate.league || '当前赛季' }}）：1 神圣石 ≈ {{ store.dcRate.latestValue }} 混沌石{{ dcRateUpdatedText }}</span>
                        <el-button
                          v-if="store.hasPendingAutoDcRate"
                          type="primary"
                          link
                          size="small"
                          :disabled="store.running"
                          @click="store.applyFetchedDcRate"
                        >应用 {{ store.dcRate.latestValue }}</el-button>
                      </div>
                    </div>
                  </div>
                </section>

                <section class="config-step">
                  <div class="config-step__index">02</div>
                  <div class="config-step__body">
                    <div class="config-step__heading">
                      <div>
                        <span class="config-step__eyebrow">识别范围</span>
                        <h3>市集网格校准</h3>
                      </div>
                      <el-tag :type="store.config.gridCalibration ? 'success' : 'warning'" size="small">
                        {{ store.config.gridCalibration ? '已校准' : '未校准' }}
                      </el-tag>
                    </div>
                    <div class="faustus-grid-row">
                      <div class="faustus-grid-main">
                        <p class="muted">请先在游戏中打开浮士德市集界面。支持按游戏窗口比例一键自动定位 12×12 网格，也可手动框选微调；保存后换分辨率或移动窗口会自动适配。</p>
                        <div class="calibration-actions">
                          <el-button
                            type="primary"
                            :loading="capturingGridPreview"
                            :disabled="store.running || store.busy"
                            @click="openAutoLocateGridDialog"
                          >
                            {{ store.config.gridCalibration ? '一键重新定位…' : '一键自动定位…' }}
                          </el-button>
                          <el-button
                            plain
                            :loading="store.busy"
                            :disabled="store.running || capturingGridPreview"
                            @click="runAction(store.calibrateGrid)"
                          >
                            {{ store.config.gridCalibration ? '重新框选网格区域' : '手动框选网格' }}
                          </el-button>
                          <el-button
                            v-if="store.config.gridCalibration"
                            plain
                            :loading="capturingGridPreview"
                            :disabled="store.running || store.busy"
                            @click="captureSavedGridPreview"
                          >
                            画面网格预览
                          </el-button>
                        </div>
                      </div>
                      <CalibrationVisualExample guide-key="faustus.grid" variant="thumb" />
                    </div>
                    <div v-if="store.config.gridCalibration && savedGridPreview" class="grid-inline-preview">
                      <div class="grid-inline-preview__head">
                        <span>当前 12×12 市集网格实机画面预览</span>
                        <div class="grid-inline-preview__actions">
                          <el-button text size="small" :loading="capturingGridPreview" @click="captureSavedGridPreview">刷新画面</el-button>
                          <el-button text size="small" @click="savedGridPreview = null">收起</el-button>
                        </div>
                      </div>
                      <div class="grid-preview-viewport">
                        <div class="grid-preview-stage" :style="buildGridPreviewStageStyle(savedGridPreview.aspectRatio)">
                          <img
                            :src="savedGridPreview.previewUrl"
                            alt="已保存 12×12 市集网格画面预览"
                            @load="event => syncPreviewImageAspectRatio(savedGridPreview, event)"
                          />
                          <span class="grid-preview-overlay" :style="buildGridOverlayStyle(savedGridPreview.gridBox)" aria-hidden="true" />
                        </div>
                      </div>
                    </div>
                    <el-alert
                      v-if="inlineGridPreviewError"
                      class="grid-inline-error"
                      type="warning"
                      :closable="true"
                      :title="inlineGridPreviewError"
                      @close="inlineGridPreviewError = ''"
                    />
                  </div>
                </section>

                <section class="config-step">
                  <div class="config-step__index">03</div>
                  <div class="config-step__body">
                    <div class="config-step__heading">
                      <div>
                        <span class="config-step__eyebrow">低价清仓 · 可选</span>
                        <h3>低价自动取出到背包</h3>
                      </div>
                      <el-switch
                        :model-value="store.config.autoWithdraw.enabled"
                        aria-label="开启低价自动取出到背包"
                        :disabled="store.running"
                        @change="onToggleAutoWithdraw"
                      />
                    </div>
                    <p class="muted">命中任一策略（类型匹配且旧价 ≤ 阈值）时，先关闭价格窗口再 Ctrl + 左键取出。其余按分段改价。</p>
                    <div class="withdraw-rules">
                      <div
                        v-for="(rule, index) in store.config.autoWithdraw.rules"
                        :key="rule.id"
                        class="withdraw-rule-card"
                        :class="{ 'is-disabled': !store.config.autoWithdraw.enabled }"
                        :data-withdraw-rule-id="rule.id"
                      >
                        <div class="withdraw-rule-card__header">
                          <span class="withdraw-rule-card__title">策略 {{ index + 1 }}</span>
                          <el-button
                            text
                            type="danger"
                            size="small"
                            :disabled="store.running"
                            @click="store.removeWithdrawRule(index)"
                          >删除</el-button>
                        </div>
                        <div class="withdraw-rule-card__body">
                          <el-select
                            :model-value="rule.itemTypes"
                            class="withdraw-item-types"
                            popper-class="faustus-withdraw-type-popper"
                            multiple
                            clearable
                            collapse-tags
                            collapse-tags-tooltip
                            :max-collapse-tags="2"
                            aria-label="低价自动取出物品类型"
                            placeholder="全部类型（不限制）"
                            :disabled="store.running || !store.config.autoWithdraw.enabled"
                            @update:model-value="value => store.updateWithdrawRule(index, { itemTypes: value })"
                          >
                            <el-option
                              v-for="item in withdrawItemTypeOptions"
                              :key="item.id"
                              :label="item.label"
                              :value="item.id"
                            >
                              <div class="withdraw-type-option">
                                <span>{{ item.label }}</span>
                                <span v-if="item.hint" class="withdraw-type-option__hint">{{ item.hint }}</span>
                              </div>
                            </el-option>
                          </el-select>
                          <div class="withdraw-inputs">
                            <el-input
                              v-model="rule.threshold"
                              aria-label="低价自动取出阈值"
                              :disabled="store.running || !store.config.autoWithdraw.enabled"
                              placeholder="例如 10"
                              @change="commitAutoWithdraw"
                            >
                              <template #prepend>旧价 ≤</template>
                            </el-input>
                            <el-select
                              :model-value="rule.currency"
                              class="withdraw-currency"
                              aria-label="低价自动取出单位"
                              :disabled="store.running || !store.config.autoWithdraw.enabled"
                              @update:model-value="value => store.updateWithdrawRule(index, { currency: value })"
                            >
                              <el-option v-for="item in currencyOptions" :key="item.value" :label="item.label" :value="item.value" />
                            </el-select>
                          </div>
                        </div>
                        <p v-if="withdrawRuleError(rule.id)" class="withdraw-rule-error">{{ withdrawRuleError(rule.id) }}</p>
                      </div>
                      <p v-if="withdrawGlobalError" class="withdraw-rule-error">{{ withdrawGlobalError }}</p>
                      <div class="withdraw-rules__footer">
                        <el-button
                          size="small"
                          :icon="Plus"
                          :disabled="store.running || !store.config.autoWithdraw.enabled"
                          @click="store.addWithdrawRule()"
                        >添加取出策略</el-button>
                        <span class="withdraw-types-hint">留空类型表示全部类型，多条策略同时生效</span>
                      </div>
                    </div>
                  </div>
                </section>

                <section class="config-step">
                  <div class="config-step__index">04</div>
                  <div class="config-step__body">
                    <div class="config-step__heading">
                      <div>
                        <span class="config-step__eyebrow">快捷触发 · 可选</span>
                        <h3>游戏内悬浮按钮</h3>
                      </div>
                      <el-switch
                        :model-value="store.overlaySettings.enabled"
                        aria-label="启用游戏内改价悬浮按钮"
                        @change="onToggleOverlay"
                      />
                    </div>
                    <p class="muted">识别到浮士德“商人”面板时自动在网格下方显现悬浮按钮，打开普通仓库不误弹；点击直接按当前配置改价，执行中再点按钮或按急停键停止。</p>
                    <div class="overlay-config">
                      <div class="overlay-config__row">
                        <span class="overlay-config__label">界面识别区域</span>
                        <el-radio-group
                          :model-value="store.overlaySettings.detectionMode"
                          size="small"
                          :disabled="store.running"
                          @change="onSelectOverlayDetectionMode"
                        >
                          <el-radio-button value="default">默认推荐（免框选）</el-radio-button>
                          <el-radio-button value="custom">自定义框选</el-radio-button>
                        </el-radio-group>
                      </div>
                      <p v-if="store.overlaySettings.detectionMode === 'default'" class="overlay-config__hint">
                        自动识别商人面板顶部固定图形特征（不依赖语言，国服/国际服通用），与普通“仓库”严格区分。
                      </p>
                      <div v-else class="overlay-config__custom">
                        <TemplateCaptureConfigurationField
                          type="faustusMerchantTitle"
                          region-key="faustusMerchantRegion"
                          label="商人面板识别模板"
                          show-guide
                          show-reset
                          @configured="onOverlayTemplateConfigured"
                        />
                      </div>
                      <div class="overlay-config__actions">
                        <el-button size="small" plain @click="onResetOverlayPosition">重置按钮默认位置</el-button>
                        <span class="overlay-config__hint">悬停按钮左侧可拖动位置</span>
                      </div>
                    </div>
                  </div>
                </section>
              </div>
            </el-card>
          </el-col>

          <el-col :xs="24" :lg="15">
            <el-card shadow="never">
              <template #header>
                <div class="card-header">
                  <div>
                    <strong>价格分段</strong>
                    <span class="card-header__sub">连续无缝衔接 · 编辑后按起始价自动排序</span>
                  </div>
                  <el-button :disabled="store.running" :icon="Plus" @click="store.addBand">添加分段</el-button>
                </div>
              </template>

              <p class="band-guide">上限自动衔接下一段起始价。按原价 <strong>80%</strong> 即打 8 折（100 → 80）。</p>

              <el-alert
                v-if="store.withdrawOverlapHint"
                class="overlap-alert"
                type="info"
                :closable="false"
                show-icon
                :title="store.withdrawOverlapHint"
              />

              <el-empty :image-size="48" v-if="!store.config.bands.length" :description="emptyBandsDescription" />
              <div v-else class="band-list">
                <div
                  v-for="(band, index) in store.config.bands"
                  :key="band.id"
                  class="band-row"
                  :data-band-id="band.id"
                >
                  <div class="band-order">{{ index + 1 }}</div>

                  <div class="band-start-group">
                    <el-input
                      v-model="band.start"
                      class="band-start"
                      aria-label="分段起始价"
                      :disabled="store.running"
                      placeholder="起始价"
                      @change="commitBands"
                    />
                    <el-select
                      v-model="band.rangeCurrency"
                      class="band-unit"
                      aria-label="分段起始单位"
                      :disabled="store.running"
                      @change="commitBands"
                    >
                      <el-option v-for="item in currencyOptions" :key="item.value" :label="item.label" :value="item.value" />
                    </el-select>
                  </div>

                  <span class="band-range-relation">≤ 旧价 &lt;</span>

                  <div v-if="index < store.config.bands.length - 1" class="band-auto-end" :title="nextBandBoundText(index)">
                    <span class="band-auto-end__badge">自动衔接</span>
                    <span class="band-auto-end__value">{{ nextBandBoundText(index) }}</span>
                  </div>
                  <div v-else class="band-max-group">
                    <el-input
                      v-model="store.config.maxPrice.value"
                      class="band-end"
                      aria-label="最高封顶价"
                      :disabled="store.running"
                      placeholder="封顶可留空(无上限)"
                      @change="commitMaxPrice"
                    />
                    <el-select
                      v-model="store.config.maxPrice.currency"
                      class="band-unit"
                      aria-label="最高封顶单位"
                      :disabled="store.running"
                      @change="commitMaxPrice"
                    >
                      <el-option v-for="item in currencyOptions" :key="item.value" :label="item.label" :value="item.value" />
                    </el-select>
                  </div>

                  <div class="band-retain-group">
                    <el-input
                      v-model="band.retainPercent"
                      class="band-retain"
                      aria-label="按原价保留百分比"
                      :disabled="store.running"
                      placeholder="如 80"
                      @change="commitBands"
                    >
                      <template #prepend>按原价</template>
                      <template #append>%</template>
                    </el-input>
                    <span v-if="retainHint(band.retainPercent)" class="band-retain-hint">{{ retainHint(band.retainPercent) }}</span>
                  </div>

                  <el-select
                    v-model="band.outputCurrency"
                    class="band-output-currency"
                    aria-label="输出单位"
                    :disabled="store.running"
                    @change="commitBands"
                  >
                    <el-option v-for="item in currencyOptions" :key="item.value" :label="`输出 ${item.label}`" :value="item.value" />
                  </el-select>

                  <div class="band-actions">
                    <el-button text type="danger" :disabled="store.running" @click="store.removeBand(index)">删除</el-button>
                  </div>
                </div>
              </div>
            </el-card>
          </el-col>

          <el-col :span="24">
            <el-card shadow="never">
              <template #header>
                <div class="card-header log-header">
                  <strong>逐件结果日志</strong>
                  <el-radio-group v-model="logFilter" size="small" class="log-filter-group" aria-label="结果日志筛选">
                    <el-radio-button
                      v-for="option in logFilterOptions"
                      :key="option.value"
                      :value="option.value"
                    >
                      {{ option.label }} ({{ logSummary[option.value] || 0 }})
                    </el-radio-button>
                  </el-radio-group>
                </div>
              </template>
              <el-table :data="filteredLogs" :empty-text="logEmptyText">
                <el-table-column prop="itemName" label="物品" min-width="140" />
                <el-table-column prop="grid" label="格子" width="90" />
                <el-table-column label="旧价" min-width="120"><template #default="{ row }">{{ priceText(row.oldPrice, row.oldCurrency) }}</template></el-table-column>
                <el-table-column label="处理结果" min-width="160">
                  <template #default="{ row }">
                    <el-tag v-if="row.reasonCode === 'withdrawn'" type="success" size="small">已取出到背包</el-tag>
                    <el-tag v-else-if="row.reasonCode === 'withdraw_inventory_full'" type="warning" size="small">背包满未取出</el-tag>
                    <div v-else-if="logResultBucket(row) === 'failed'" class="result-cell-group">
                      <el-tag type="danger" size="small">改价失败</el-tag>
                      <span v-if="row.newPrice" class="result-plan-price">计划 {{ priceText(row.newPrice, row.newCurrency) }}</span>
                    </div>
                    <el-tag v-else-if="logResultBucket(row) === 'skipped'" type="info" size="small">已跳过</el-tag>
                    <span v-else>{{ priceText(row.newPrice, row.newCurrency) }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="结果原因" min-width="220"><template #default="{ row }">{{ reasonLabel(row.reasonCode) }}</template></el-table-column>
              </el-table>
            </el-card>
          </el-col>
        </el-row>
    </template>
    <FaustusBatchListingTab v-else />
    <el-dialog
      v-model="autoLocateDialogOpen"
      append-to-body
      title="一键自动定位浮士德 12×12 市集网格"
      width="min(540px, 92vw)"
      align-center
      :close-on-click-modal="false"
      :close-on-press-escape="!capturingGridPreview"
      :show-close="!capturingGridPreview"
      @close="resetAutoLocateDialog"
    >
      <div class="grid-review">
        <strong>请先在游戏中打开浮士德“商人”市集页，确保左侧 12×12 网格完整可见。</strong>
        <div v-if="!autoLocateCandidate" class="grid-review__reference">
          <div class="grid-review__reference-head">
            <span>目标区域参考 · 浮士德 12×12 市集网格</span>
            <small>中文实机示例；绿框仅贴格子外框，红框为页签禁区</small>
          </div>
          <div class="grid-review__reference-frame">
            <img :src="faustusGridExample" alt="浮士德市集 12×12 网格中文实机参考示例" />
            <span class="grid-review__reference-dont" aria-hidden="true" />
            <span class="grid-review__reference-do" aria-hidden="true" />
          </div>
          <p>点击下方按钮后，助手会按当前游戏窗口高度比例推算 12×12 市集网格并截取真实画面叠加绿线预览，确认对齐后再保存。</p>
        </div>
        <template v-else>
          <div class="grid-review__capture">
            <div class="grid-review__capture-head">
              <span>本次实际截取 · 叠加 12×12 绿网格预览（尚未保存）</span>
              <small>{{ autoLocateCandidate.estimated.width }} × {{ autoLocateCandidate.estimated.height }} · 自动适配窗口变化</small>
            </div>
            <div class="grid-preview-viewport">
              <div class="grid-preview-stage" :style="buildGridPreviewStageStyle(autoLocateCandidate.aspectRatio)">
                <img
                  :src="autoLocateCandidate.previewUrl"
                  alt="自动定位 12×12 浮士德市集网格画面预览"
                  @load="event => syncPreviewImageAspectRatio(autoLocateCandidate, event)"
                />
                <span class="grid-preview-overlay" :style="buildGridOverlayStyle(autoLocateCandidate.gridBox)" aria-hidden="true" />
              </div>
            </div>
          </div>
          <p>请核对绿色 12×12 网格线是否紧贴市集格子外框。若存在轻微偏差，可改用手动框选微调兜底。</p>
        </template>
        <el-alert v-if="autoLocateDialogError" type="warning" :closable="false" :title="autoLocateDialogError" />
      </div>
      <template #footer>
        <el-button :disabled="capturingGridPreview" @click="autoLocateDialogOpen = false">取消</el-button>
        <el-button :disabled="capturingGridPreview" @click="switchToManualGridPick">改用手动框选</el-button>
        <el-button :type="autoLocateCandidate ? 'default' : 'primary'" :loading="capturingGridPreview" @click="captureAutoLocateGridPreview">
          {{ autoLocateCandidate || autoLocateDialogError ? '重新截取' : '已打开市集页，截取并预览' }}
        </el-button>
        <el-button v-if="autoLocateCandidate" type="primary" :disabled="capturingGridPreview" @click="confirmAutoLocateGrid">
          {{ store.config.gridCalibration ? '确认覆盖' : '确认保存' }}
        </el-button>
      </template>
    </el-dialog>
  </PrimaryPageShell>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Plus } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import FaustusBatchListingTab from './FaustusBatchListingTab.vue'
import CalibrationVisualExample from '@/components/configuration/CalibrationVisualExample.vue'
import TemplateCaptureConfigurationField from '@/components/configuration/TemplateCaptureConfigurationField.vue'
import {
  buildGridPreviewStageStyle,
  buildRegionSignature,
  computePreviewAspectRatio,
  shouldAutoRefreshSavedPreview
} from '@/components/configuration/gridPreviewStage.js'
import faustusGridExample from '@/assets/images/title-calibration/faustus-grid-example.webp'
import { electronApi } from '@/api/electron.js'
import { estimateFaustusGridRegion, resolveHudRelativeRegion } from '../../../shared/poeHudGeometry.js'
import { useFaustusStore } from './faustusStore.js'
import { FAUSTUS_STAGE_LABELS } from '../../../shared/faustusStages.js'
import { useSettingsStore } from '@/domains/settings/settingsStore.js'
import { usePoeAccountStore } from '@/stores/poeAccount.js'
import { isPermanentLeagueName } from '../../../shared/priceCheckMetadata.js'
import { isChallengeCurrencyIsolatedLeague } from '../../../shared/leagueScope.js'
import {
  FAUSTUS_CURRENCY_LABELS,
  FAUSTUS_LOG_FILTER_OPTIONS,
  FAUSTUS_WITHDRAW_ITEM_TYPES,
  classifyFaustusLogResult,
  filterFaustusLogs,
  formatFaustusReasonCode,
  formatFaustusRetainHint,
  formatFaustusValidationError,
  summarizeFaustusLogs
} from '../../../shared/faustusPricing.js'

const store = useFaustusStore()
const pageTabs = Object.freeze([
  { name: 'reprice', label: '分段改价与取出' },
  { name: 'batch-list', label: '批量上架' }
])
const batchStatusLabel = computed(() => ({
  idle: '就绪',
  scanning: '扫描背包中',
  preparing: '准备上架中',
  listing: '批量上架中',
  shop_full: '商店页已满',
  completed: '上架完成',
  stopped: '已停止',
  failed: '异常'
}[store.batchListingState.status] || '就绪'))
const settingsStore = useSettingsStore()
const poeAccountStore = usePoeAccountStore()
const isCnPermanentLeague = computed(() => !store.isInternational && isPermanentLeagueName(poeAccountStore.settings?.league || ''))
const isCnIsolatedLeague = computed(() => !store.isInternational && isChallengeCurrencyIsolatedLeague(poeAccountStore.settings?.league || ''))
const cnIsolatedLeagueHint = computed(() => (
  isCnPermanentLeague.value
    ? '永久区不套用挑战赛季行情，请手动填写神圣石比例'
    : '当前为特殊赛季，不套用挑战赛季行情，请手动填写神圣石比例'
))
const dcRateSourceLabel = computed(() => store.isInternational ? 'poe.ninja' : '国服价格库')
const currencyOptions = Object.entries(FAUSTUS_CURRENCY_LABELS).map(([value, label]) => ({ value, label }))
const withdrawItemTypeOptions = FAUSTUS_WITHDRAW_ITEM_TYPES
const logFilterOptions = FAUSTUS_LOG_FILTER_OPTIONS
const logFilter = ref('all')
const autoLocateDialogOpen = ref(false)
const capturingGridPreview = ref(false)
const autoLocateCandidate = ref(null)
const autoLocateDialogError = ref('')
const savedGridPreview = ref(null)
const inlineGridPreviewError = ref('')
let savedGridPreviewRequestSeq = 0
const faustusGridSignature = computed(() => buildRegionSignature(store.config.gridCalibration))

function syncPreviewImageAspectRatio(target, event) {
  const img = event?.target
  if (!target || !img) return
  const naturalWidth = Number(img.naturalWidth)
  const naturalHeight = Number(img.naturalHeight)
  if (naturalWidth > 0 && naturalHeight > 0) {
    target.aspectRatio = Number((naturalWidth / naturalHeight).toFixed(6))
  }
}

watch(faustusGridSignature, (nextSignature) => {
  inlineGridPreviewError.value = ''
  const action = shouldAutoRefreshSavedPreview({
    hasPreview: Boolean(savedGridPreview.value),
    previewRegionSignature: savedGridPreview.value?.regionSignature || '',
    nextRegionSignature: nextSignature
  })
  if (action === 'clear') {
    savedGridPreview.value = null
  } else if (action === 'refresh') {
    void captureSavedGridPreview({ clearOnFailure: true })
  }
})
const logSummary = computed(() => summarizeFaustusLogs(store.logs))
const filteredLogs = computed(() => filterFaustusLogs(store.logs, logFilter.value))
const logEmptyText = computed(() => (
  store.logs.length > 0 && logFilter.value !== 'all'
    ? '当前筛选条件下暂无结果'
    : '本次运行暂无结果'
))
const statusLabel = computed(() => FAUSTUS_STAGE_LABELS[store.state.stage] || ({ idle: '空闲', preparing: '正在准备改价', running: '运行中', stopping: '停止中', stopped: '已停止', completed: '已完成', failed: '失败' }[store.state.status] || store.state.status))
const validationSummary = computed(() => store.validation.errors
  .map(item => formatFaustusValidationError(item, store.config))
  .join('；'))
const startBlockedReason = computed(() => {
  if (store.running) return '改价正在运行，请使用全局紧急停止快捷键结束'
  if (!store.validation.valid) return validationSummary.value || '请先修正价格配置'
  if (!store.config.gridCalibration) return '请先选择市集网格区域'
  return ''
})
const lastRunFailureNotice = computed(() => {
  if (store.running) return ''
  const { status, reasonCode } = store.state || {}
  if (!['stopped', 'failed'].includes(status) || !reasonCode) return ''
  if (['user', 'shortcut', 'completed', 'application_exit'].includes(reasonCode)) return ''
  return `${status === 'failed' ? '上次运行失败' : '上次运行已中止'}：${formatFaustusReasonCode(reasonCode)}`
})
const emptyBandsDescription = computed(() => (
  store.config.autoWithdraw?.enabled
    ? '当前为纯清仓模式：仅自动取出低价物品，如需改价请点击“添加分段”'
    : '请至少添加一个价格分段，或开启“低价自动取出”'
))
const withdrawGlobalError = computed(() => {
  const err = store.validation.errors.find(item => item.field === 'autoWithdraw.rules')
  return err ? formatFaustusValidationError(err, store.config) : ''
})
const emergencyStopShortcut = computed(() => settingsStore.globalShortcuts.end)
const selectedDcRateLeague = computed(() => store.config.dcRateLeague || store.dcRate.league || '')
const dcRateLeagueOptions = computed(() => {
  const items = Array.isArray(store.dcRate.leagues) ? store.dcRate.leagues : []
  const current = selectedDcRateLeague.value
  if (current && !items.some(item => item.id === current)) {
    return [{ id: current, name: current }, ...items]
  }
  return items
})
const dcRateUpdatedText = computed(() => {
  const ts = Date.parse(store.dcRate.updatedAt || '')
  if (!Number.isFinite(ts)) return ''
  const date = new Date(ts)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return ` · ${hh}:${mm}`
})

function currencyLabel(value) { return FAUSTUS_CURRENCY_LABELS[value] || value || '—' }
function priceText(value, currency) { return value ? `${value} ${currencyLabel(currency)}` : '—' }
function reasonLabel(code) { return formatFaustusReasonCode(code) }
function logResultBucket(row) { return classifyFaustusLogResult(row) }
function retainHint(value) { return formatFaustusRetainHint(value) }
function nextBandBoundText(index) {
  const next = store.config.bands[index + 1]
  if (!next || !String(next.start || '').trim()) return '待下一段填写起始价'
  return `${next.start} ${currencyLabel(next.rangeCurrency)}`
}
function fieldError(field) { return String(store.config[field] ?? '').trim() && store.validation.errors.find(item => item.field === field) ? '请输入有效的正数比例' : '' }
function withdrawRuleError(ruleId) {
  const err = store.validation.errors.find(item => item.field?.startsWith('autoWithdraw.rules.') && item.bandId === ruleId)
  return err ? formatFaustusValidationError(err, store.config) : ''
}
function onToggleAutoWithdraw(enabled) { store.setAutoWithdrawEnabled(enabled) }
async function onToggleOverlay(enabled) {
  try {
    await store.setOverlayEnabled(enabled)
    ElMessage.success(enabled ? '已开启浮士德改价悬浮按钮，打开商人面板时自动显现' : '已关闭浮士德改价悬浮按钮')
  } catch (error) {
    ElMessage.warning(error?.message || '切换浮士德悬浮按钮失败')
  }
}
async function onSelectOverlayDetectionMode(mode) {
  try {
    const result = await store.setOverlayDetectionMode(mode)
    if (result?.disabledForConfiguration) {
      ElMessage.warning(result.reason || '自定义识别模式尚未框选商人面板模板，已暂停悬浮按钮')
    }
  } catch (error) {
    ElMessage.warning(error?.message || '切换界面识别区域模式失败')
  }
}
async function onOverlayTemplateConfigured() {
  if (!store.overlaySettings.enabled) return
  try {
    await store.syncRuntime()
  } catch (error) {
    ElMessage.warning(error?.message || '同步商人面板识别模板失败')
  }
}
async function onResetOverlayPosition() {
  try {
    await store.resetOverlayPosition()
    ElMessage.success('已重置浮士德悬浮按钮默认位置')
  } catch (error) {
    ElMessage.error(error?.message || '重置按钮位置失败')
  }
}
function commitBands() { store.updateConfig({ bands: store.config.bands }, { sortBands: true }) }
function commitAutoWithdraw() { store.updateAutoWithdraw(store.config.autoWithdraw) }
function commitMaxPrice() { store.updateMaxPrice(store.config.maxPrice) }
function commitChaosPerDivine() { store.updateManualChaosPerDivine(store.config.chaosPerDivine) }
function onSelectDcRateLeague(league) { void store.selectDcRateLeague(league) }
function refreshDcRate() { void store.syncInternationalDcRate({ force: true }) }
async function runAction(action) {
  try { await action() } catch (error) { ElMessage.error(error?.message || '操作失败') }
}

function buildGridOverlayStyle(box = {}) {
  return {
    left: `${box.leftPct ?? 0}%`,
    top: `${box.topPct ?? 0}%`,
    width: `${box.widthPct ?? 100}%`,
    height: `${box.heightPct ?? 100}%`,
    backgroundSize: `${100 / 12}% ${100 / 12}%`
  }
}

function openAutoLocateGridDialog() {
  autoLocateDialogError.value = ''
  autoLocateCandidate.value = null
  autoLocateDialogOpen.value = true
}

function resetAutoLocateDialog() {
  autoLocateDialogError.value = ''
  autoLocateCandidate.value = null
}

function switchToManualGridPick() {
  autoLocateDialogOpen.value = false
  void runAction(store.calibrateGrid)
}

async function captureAutoLocateGridPreview() {
  if (capturingGridPreview.value) return
  capturingGridPreview.value = true
  autoLocateDialogError.value = ''
  try {
    const bounds = await electronApi.window.getGameClientBounds?.()
    if (!bounds?.success || !bounds.clientRect) {
      throw new Error(bounds?.error?.message || bounds?.error || '请先启动《流放之路 1》并打开浮士德市集界面后再试')
    }
    const estimated = estimateFaustusGridRegion(bounds.clientRect)
    if (!estimated) {
      throw new Error('游戏窗口尺寸异常，无法推算浮士德 12×12 网格，请改用手动框选')
    }
    const shot = await electronApi.window.captureRegionPreview?.({
      region: estimated,
      padding: 28,
      activateGame: true,
      lowVarianceMessage: '截取画面信息过少，请确认游戏中已打开浮士德市集界面且未被遮挡'
    })
    if (!shot?.success || !shot.previewUrl) {
      throw new Error(shot?.error?.message || shot?.error || '截取浮士德市集画面失败，请重试或改用手动框选')
    }
    autoLocateCandidate.value = {
      estimated,
      displayId: shot.displayId || 'auto',
      scaleFactor: bounds.scaleFactor || shot.scaleFactor || 1,
      previewUrl: shot.previewUrl,
      gridBox: shot.gridBox,
      aspectRatio: computePreviewAspectRatio(shot.captureRegion, 1),
      regionSignature: buildRegionSignature(estimated)
    }
  } catch (error) {
    autoLocateDialogError.value = error?.message || '自动定位预览失败，请重试或改用手动框选'
  } finally {
    capturingGridPreview.value = false
  }
}

function confirmAutoLocateGrid() {
  if (!autoLocateCandidate.value) return
  const confirmed = autoLocateCandidate.value
  try {
    store.saveAutoLocatedGrid({
      estimated: confirmed.estimated,
      scaleFactor: confirmed.scaleFactor,
      displayId: confirmed.displayId
    })
    savedGridPreview.value = {
      previewUrl: confirmed.previewUrl,
      gridBox: confirmed.gridBox,
      aspectRatio: confirmed.aspectRatio || 1,
      regionSignature: confirmed.regionSignature || buildRegionSignature(confirmed.estimated)
    }
    autoLocateDialogOpen.value = false
    ElMessage.success('已保存浮士德 12×12 市集网格（已启用窗口自适应）')
  } catch (error) {
    autoLocateDialogError.value = error?.message || '保存浮士德市集网格失败'
  }
}

async function captureSavedGridPreview({ clearOnFailure = false } = {}) {
  if (!store.config.gridCalibration) return
  if (capturingGridPreview.value && !clearOnFailure) return
  const requestSeq = ++savedGridPreviewRequestSeq
  capturingGridPreview.value = true
  inlineGridPreviewError.value = ''
  try {
    const rawCalibration = store.config.gridCalibration
    let targetRegion = rawCalibration
    if (targetRegion?.relative) {
      try {
        const bounds = await electronApi.window.getGameClientBounds?.()
        if (bounds?.success && bounds.clientRect) {
          const resolved = resolveHudRelativeRegion(targetRegion, bounds.clientRect)
          if (resolved) targetRegion = resolved
        }
      } catch { /* 回退已保存物理坐标 */ }
    }
    const shot = await electronApi.window.captureRegionPreview?.({
      region: targetRegion,
      padding: 28,
      activateGame: true,
      lowVarianceMessage: '截取画面信息过少，请确认游戏中已打开浮士德市集界面且未被遮挡'
    })
    if (requestSeq !== savedGridPreviewRequestSeq) return
    if (!shot?.success || !shot.previewUrl) {
      throw new Error(shot?.error?.message || shot?.error || '无法截取当前市集网格画面')
    }
    savedGridPreview.value = {
      previewUrl: shot.previewUrl,
      gridBox: shot.gridBox,
      aspectRatio: computePreviewAspectRatio(shot.captureRegion, 1),
      regionSignature: buildRegionSignature(rawCalibration)
    }
  } catch (error) {
    if (requestSeq !== savedGridPreviewRequestSeq) return
    if (clearOnFailure) savedGridPreview.value = null
    inlineGridPreviewError.value = error?.message || '画面网格预览失败'
  } finally {
    if (requestSeq === savedGridPreviewRequestSeq) capturingGridPreview.value = false
  }
}

onMounted(() => {
  store.connect()
  if (store.isInternational || !isCnIsolatedLeague.value) {
    void store.syncInternationalDcRate()
  }
})
onUnmounted(() => {
  store.disconnect()
})
</script>

<style scoped lang="less">
.card-header, .config-card-title, .config-step__heading, .run-controls { display: flex; align-items: center; }
.run-guide { display: grid; gap: 4px; margin-bottom: 10px; color: var(--text-secondary); font-size: 12px; }
.muted { margin: 0; color: var(--text-secondary); font-size: 13px; }
.content-grid { margin-top: 0; }
.card-header, .config-card-title, .config-step__heading { justify-content: space-between; gap: 12px; }
.card-header__sub { margin-left: 10px; color: var(--text-secondary); font-size: 12px; font-weight: 400; }
.config-card-title span { color: var(--text-secondary); font-size: 12px; font-weight: 400; }
.config-flow { display: flex; flex-direction: column; }
.config-step { display: grid; grid-template-columns: 36px minmax(0, 1fr); gap: 12px; padding: 2px 0 12px; }
.config-step + .config-step { padding-top: 12px; border-top: 1px solid var(--border-base); }
.config-step:last-child { padding-bottom: 2px; }
.config-step__index { width: 32px; height: 32px; display: grid; place-items: center; border: 1px solid color-mix(in srgb, var(--brand-color) 48%, var(--border-base)); border-radius: 8px; background: color-mix(in srgb, var(--brand-color) 8%, transparent); color: var(--brand-color); font-size: 11px; font-weight: 700; letter-spacing: .04em; }
.config-step__body { min-width: 0; }
.config-step__heading { align-items: flex-start; }
.config-step__eyebrow { display: block; margin-bottom: 4px; color: var(--text-secondary); font-size: 11px; letter-spacing: .08em; }
.config-step h3 { margin: 0; color: var(--text-primary); font-size: 15px; line-height: 1.35; }
.config-step__required { margin-top: 17px; color: var(--el-color-warning); font-size: 11px; }
.config-step .muted { margin-top: 7px; line-height: 1.55; }
.exchange-form { margin-top: 14px; }
.exchange-form :deep(.el-form-item) { margin-bottom: 0; }
.exchange-form :deep(.el-form-item__error) { position: static; padding-top: 7px; }
.withdraw-rules { margin-top: 14px; display: flex; flex-direction: column; gap: 10px; }
.withdraw-rule-card { padding: 10px; border: 1px solid var(--border-base); border-radius: 8px; background: color-mix(in srgb, var(--bg-secondary) 55%, transparent); display: flex; flex-direction: column; gap: 8px; }
.withdraw-rule-card.is-disabled { opacity: .72; }
.withdraw-rule-card__header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.withdraw-rule-card__title { color: var(--text-secondary); font-size: 12px; font-weight: 600; }
.withdraw-rule-card__body { display: flex; flex-direction: column; gap: 8px; }
.withdraw-rule-error { margin: 0; color: var(--el-color-danger); font-size: 12px; line-height: 1.4; }
.withdraw-rules__footer { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; }
.withdraw-inputs { display: grid; grid-template-columns: minmax(0, 1fr) 104px; gap: 8px; width: 100%; }
.withdraw-currency, .withdraw-item-types { width: 100%; }
.withdraw-types-hint { margin: 0; color: var(--text-secondary); font-size: 12px; line-height: 1.45; }
.overlay-config { margin-top: 12px; display: flex; flex-direction: column; gap: 10px; }
.overlay-config__row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.overlay-config__label { color: var(--text-primary); font-size: 13px; font-weight: 500; }
.overlay-config__custom { margin-top: 2px; }
.overlay-config__actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; }
.overlay-config__hint { margin: 0; color: var(--text-secondary); font-size: 12px; line-height: 1.45; }
.log-header { flex-wrap: wrap; }
.log-filter-group { flex-wrap: wrap; }
.result-cell-group { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.result-plan-price { color: var(--text-secondary); font-size: 12px; }
.dc-rate-auto { margin-top: 10px; display: flex; flex-direction: column; gap: 6px; }
.dc-rate-auto__controls { display: flex; align-items: center; gap: 8px; }
.dc-rate-auto__league { flex: 1; min-width: 0; }
.dc-rate-auto__meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 12px; color: var(--text-secondary); line-height: 1.45; }
.dc-rate-auto__meta--error { color: var(--el-color-warning); }
.faustus-grid-row { display: flex; align-items: center; justify-content: space-between; gap: 14px; margin-top: 8px; }
.faustus-grid-main { flex: 1 1 auto; min-width: 0; }
.faustus-grid-main .muted { margin-top: 0; }
.calibration-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.calibration-actions .el-button { margin-left: 0; }
.grid-inline-error { margin-top: 10px; }
.grid-inline-preview { display: grid; gap: 8px; margin-top: 10px; padding: 10px 12px; border: 1px solid var(--border-base); border-radius: 8px; background: color-mix(in srgb, var(--surface-2, var(--bg-secondary)) 56%, var(--surface-1, var(--bg-primary))); }
.grid-inline-preview__head, .grid-review__reference-head, .grid-review__capture-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 10px; font-size: 12px; color: var(--text-primary); }
.grid-inline-preview__head small, .grid-review__reference-head small, .grid-review__capture-head small { font-size: 11px; color: var(--text-secondary); }
.grid-inline-preview__actions { display: inline-flex; align-items: center; gap: 4px; }
.grid-preview-viewport { display: flex; justify-content: center; align-items: center; width: 100%; overflow: hidden; border-radius: 6px; border: 1px solid var(--border-base); background: #0b0d10; }
.grid-preview-stage { position: relative; display: block; max-width: 100%; line-height: 0; overflow: hidden; }
.grid-preview-stage img { display: block; width: 100%; height: 100%; }
.grid-preview-overlay { position: absolute; box-sizing: border-box; border: 2px solid var(--success-color, #22c55e); background-color: color-mix(in srgb, var(--success-color, #22c55e) 10%, transparent); background-image: linear-gradient(to right, rgba(34, 197, 94, 0.85) 1px, transparent 1px), linear-gradient(to bottom, rgba(34, 197, 94, 0.85) 1px, transparent 1px); box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.65); pointer-events: none; }
.grid-review { display: grid; gap: 12px; line-height: 1.6; }
.grid-review p { margin: 0; color: var(--el-text-color-regular); }
.grid-review__reference, .grid-review__capture { display: grid; gap: 8px; padding: 10px 12px; border: 1px solid var(--border-base); border-radius: 8px; background: var(--el-fill-color-light); }
.grid-review__reference-frame { position: relative; width: 100%; max-width: 280px; margin: 0 auto; overflow: hidden; border-radius: 6px; border: 1px solid var(--border-base); background: #0b0d10; }
.grid-review__reference-frame img { display: block; width: 100%; height: auto; }
.grid-review__reference-dont { position: absolute; left: 1.59%; top: 0.79%; width: 96.83%; height: 10.00%; box-sizing: border-box; border: 1.5px dashed #ef4444; border-radius: 3px; background: rgba(239, 68, 68, 0.16); }
.grid-review__reference-do { position: absolute; left: 2.30%; top: 11.43%; width: 95.40%; height: 85.86%; box-sizing: border-box; border: 2px solid #22c55e; border-radius: 3px; background-color: rgba(34, 197, 94, 0.08); background-size: calc(100% / 12) calc(100% / 12); background-image: linear-gradient(to right, rgba(34, 197, 94, 0.78) 1px, transparent 1px), linear-gradient(to bottom, rgba(34, 197, 94, 0.78) 1px, transparent 1px); box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55); }
.band-guide { margin: 0 0 12px; color: var(--text-secondary); font-size: 12px; line-height: 1.55; }
.band-guide strong { color: var(--text-primary); font-weight: 600; }
.overlap-alert { margin-bottom: 12px; }
.band-list { overflow-x: auto; }
.band-row { display: grid; grid-template-columns: 28px minmax(175px, 1.05fr) max-content minmax(195px, 1.15fr) auto; grid-template-rows: auto auto; align-items: center; gap: 8px 10px; min-width: 510px; padding: 12px 0; border-bottom: 1px solid var(--border-base); }
.band-order { grid-column: 1; grid-row: 1 / 3; color: var(--text-secondary); text-align: center; font-weight: 600; }
.band-start-group, .band-max-group { display: grid; grid-template-columns: minmax(76px, 1fr) 92px; gap: 6px; min-width: 0; }
.band-start-group { grid-column: 2; grid-row: 1; }
.band-range-relation { grid-column: 3; grid-row: 1; white-space: nowrap; color: var(--text-secondary); font-size: 13px; }
.band-auto-end, .band-max-group { grid-column: 4; grid-row: 1; }
.band-auto-end { display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 0 10px; border: 1px dashed var(--border-base); border-radius: 6px; background: color-mix(in srgb, var(--bg-secondary) 70%, transparent); font-size: 12px; overflow: hidden; }
.band-auto-end__badge { flex-shrink: 0; padding: 1px 6px; border-radius: 4px; background: color-mix(in srgb, var(--brand-color) 14%, transparent); color: var(--brand-color); font-size: 11px; }
.band-auto-end__value { color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.band-retain-group { grid-column: 2 / 4; grid-row: 2; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.band-retain { width: 196px; max-width: 100%; }
.band-retain-hint { color: var(--text-secondary); font-size: 12px; white-space: nowrap; }
.band-output-currency { grid-column: 4; grid-row: 2; width: 100%; }
.band-actions { grid-column: 5; grid-row: 1 / 3; display: flex; white-space: nowrap; }
.validation-alert { margin-bottom: 12px; }
.run-controls { flex-wrap: wrap; gap: 10px; }
.start-blocked-reason { color: var(--text-primary); font-size: 13px; }
.emergency-stop-hint { color: var(--text-secondary); font-size: 13px; }
.emergency-stop-hint kbd { margin-left: 4px; padding: 2px 7px; border: 1px solid var(--border-base); border-bottom-width: 2px; border-radius: 4px; background: var(--bg-secondary); color: var(--text-primary); font: inherit; }
@media (max-width: 520px) { .config-step { grid-template-columns: 1fr; } .config-step__index { margin-bottom: -2px; } .calibration-actions { flex-direction: column; } .calibration-actions .el-button { width: 100%; } .withdraw-inputs { grid-template-columns: 1fr; } }
</style>

<style lang="less">
.faustus-withdraw-type-popper {
  .withdraw-type-option {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
  }

  .withdraw-type-option__hint {
    color: var(--text-secondary);
    font-size: 12px;
  }
}
</style>
