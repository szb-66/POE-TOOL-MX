<template>
  <PrimaryPageShell
    ref="page"
    v-model:active-tab="activeTab"
    class="combat-page"
    :tabs="combatTabs"
    help-page-id="combat"
  >

      <template v-if="mechanicRollerStore.running" #tabs-extra>
        <el-button type="danger" @click="stopMapMechanicRoller()">
          {{ mechanicRollerStore.status === 'starting' ? '取消洗词初始化' : '停止洗词' }}
        </el-button>
      </template>

      <el-alert v-if="!combatInputEnabled" title="当前服务器暂未开放刷图辅助，可先保存配置。" type="info" :closable="false" class="server-alert" />

      <template v-if="activeTab === 'potion'">
        <el-card shadow="never" class="section-card combat-module" data-module="combat-settings">
          <template #header>
            <div class="module-header">
              <div class="module-title">
                <strong>喝药配置</strong>
                <el-tooltip content="统一启停已开启的被动喝药、自动喝药与主动触发子项，并配置安全区自动暂停。" placement="top">
                  <el-icon class="module-help" tabindex="0" aria-label="查看喝药配置说明"><QuestionFilled /></el-icon>
                </el-tooltip>
                <el-tag :type="combatStatusTagType">{{ combatStatusLabel }}</el-tag>
              </div>
              <div class="module-action">
                <el-button v-if="combatStore.active" type="danger" @click="stopCombatAssist">停止喝药</el-button>
                <el-button v-else type="primary" :disabled="!combatInputEnabled" @click="startCombatAssist">开始喝药</el-button>
              </div>
            </div>
          </template>

          <div v-if="combatErrorMessage" class="module-error configuration-correction-alert">
            <el-alert type="error" :title="combatErrorMessage" show-icon :closable="false" />
            <el-button v-if="activeCorrectionIssue" type="warning" plain @click="openCombatCorrection(activeCorrectionAction, activeCorrectionFailure)">
              重新配置
            </el-button>
          </div>

          <div v-if="combatStore.active && config.autoPauseInSafeZone && combatStore.areaGate.warning" class="module-error">
            <el-alert type="info" :title="combatStore.areaGate.warning" show-icon :closable="false" />
          </div>

          <div class="safe-zone-row">
            <el-switch v-model="config.autoPauseInSafeZone" />
            <span class="safe-zone-label">进入安全区自动暂停</span>
            <el-tooltip
              content="进入城镇、藏身处、无怪中转区（君锋镇/黄金港/矿坑营地/圣域大厅等）或过图读条、断线时自动暂停按键，进入战斗地图（含兽园）后立即恢复；依赖 Client.txt 日志监听，日志未就绪时保持运行。"
              placement="top"
            >
              <el-icon class="module-help" tabindex="0" aria-label="查看安全区自动暂停说明"><QuestionFilled /></el-icon>
            </el-tooltip>
            <el-tag v-if="config.autoPauseInSafeZone && areaGateBadgeText" size="small" :type="areaGateBadgeType">
              {{ areaGateBadgeText }}
            </el-tag>
          </div>
        </el-card>

        <el-card shadow="never" class="section-card combat-module" data-module="passive-potion">
          <template #header>
            <div class="module-header">
              <div class="module-title">
                <strong>被动喝药</strong>
                <el-tooltip content="通过生命与魔力球像素颜色自动触发药剂（生命与魔力各自独立限流，互不阻塞）；开启对应药剂开关并启动上方喝药配置后生效，仅在游戏窗口位于前台时检测，按住 Alt/Ctrl/Win 时自动暂缓发键以避免误触组合快捷键。" placement="top">
                  <el-icon class="module-help" tabindex="0" aria-label="查看被动喝药说明"><QuestionFilled /></el-icon>
                </el-tooltip>
              </div>
            </div>
          </template>

          <el-row class="resource-grid app-grid" :gutter="16">
            <el-col v-for="resource in resources" :key="resource.key" :xs="24" :md="12">
              <el-card class="resource-card" shadow="never">
                <template #header>
                  <div class="card-title">
                    <span>{{ resource.label }}</span>
                    <el-switch v-model="config.potion[resource.key].enabled" />
                  </div>
                </template>

                <el-form label-width="120px" label-position="left">
                  <el-form-item label="检测坐标">
                    <div class="position-row">
                      <CoordinateConfigurationField
                        class="combat-coordinate-field"
                        :model-value="config.potion[resource.key].point"
                        :loading="pickingTarget === resource.key"
                        :disabled="Boolean(pickingTarget) && pickingTarget !== resource.key"
                        @update:model-value="config.potion[resource.key].point = $event"
                        @pick="pickCoordinate(resource.key)"
                      />
                      <el-button
                        plain
                        :loading="autoLocatingTarget === resource.key"
                        :disabled="Boolean(pickingTarget)"
                        @click="autoLocateOrb(resource)"
                      >自动定位</el-button>
                      <el-button :loading="samplingTarget === resource.key" @click="samplePixel(resource)">读取颜色</el-button>
                    </div>
                  </el-form-item>
                  <el-form-item :label="`${resource.channelLabel}阈值`">
                    <el-input-number
                      :model-value="config.potion[resource.key].threshold"
                      :min="0"
                      :max="255"
                      @change="value => updateNumericField(config.potion[resource.key], 'threshold', value, 0, 255)"
                    />
                    <span class="hint">检测分量低于该值时触发</span>
                  </el-form-item>
                  <el-form-item label="触发按键">
                    <KeySequenceCapture v-model="config.potion[resource.key].keys" />
                  </el-form-item>
                  <el-form-item label="回复模式">
                    <el-radio-group v-model="config.potion[resource.key].recoveryMode">
                      <el-radio-button value="duration">持续回复</el-radio-button>
                      <el-radio-button value="instant">立即回复</el-radio-button>
                    </el-radio-group>
                    <span class="hint">瞬回药剂建议选立即回复</span>
                  </el-form-item>
                  <el-form-item
                    :label="config.potion[resource.key].recoveryMode === 'instant' ? '重复间隔' : '恢复冷却'"
                  >
                    <el-input-number
                      v-if="config.potion[resource.key].recoveryMode === 'instant'"
                      :model-value="config.potion[resource.key].instantIntervalMs"
                      :min="10"
                      :step="10"
                      @change="value => updateNumericField(config.potion[resource.key], 'instantIntervalMs', value, 10)"
                    />
                    <el-input-number
                      v-else
                      :model-value="config.potion[resource.key].recoveryCooldownMs"
                      :min="1"
                      :step="50"
                      @change="value => updateNumericField(config.potion[resource.key], 'recoveryCooldownMs', value, 1)"
                    />
                    <span class="unit">毫秒</span>
                  </el-form-item>
                  <el-form-item v-if="samples[resource.key]" label="采样结果">
                    <div class="sample-result-row">
                      <el-tag :type="samples[resource.key].triggered ? 'danger' : 'success'">
                        RGB({{ samples[resource.key].color.r }}, {{ samples[resource.key].color.g }}, {{ samples[resource.key].color.b }}) ·
                        {{ resource.channelLabel }}={{ samples[resource.key].value }} ·
                        {{ samples[resource.key].triggered ? '会触发' : '不会触发' }}
                      </el-tag>
                      <el-button
                        v-if="suggestedSampleThreshold(resource.key) !== null"
                        size="small"
                        link
                        type="primary"
                        @click="applySuggestedThreshold(resource.key)"
                      >
                        采用建议阈值 {{ suggestedSampleThreshold(resource.key) }}
                      </el-button>
                    </div>
                  </el-form-item>
                </el-form>
                <CalibrationVisualExample
                  :guide-key="resource.key === 'health' ? 'combat.potion.health' : 'combat.potion.mana'"
                  variant="strip"
                  class="combat-guide"
                />
              </el-card>
            </el-col>
          </el-row>

          <el-collapse v-model="passiveAdvancedPanels" class="passive-protection-collapse" data-module="passive-frequency-protection">
            <el-collapse-item name="frequency-protection">
              <template #title>
                <div class="passive-protection-header">
                  <span class="passive-protection-title">被动喝药频率保护</span>
                  <span class="passive-protection-summary">{{ passiveFrequencySummary }}</span>
                </div>
              </template>
              <el-form inline class="frequency-form">
                <el-form-item label="检测间隔">
                  <el-input-number
                    :model-value="config.potion.scanIntervalMs"
                    :min="10"
                    :step="10"
                    @change="value => updateNumericField(config.potion, 'scanIntervalMs', value, 10)"
                  />
                  <span class="unit">毫秒</span>
                </el-form-item>
                <el-form-item label="每秒最多触发">
                  <el-input-number
                    :model-value="config.potion.maxTriggersPerSecond"
                    :min="1"
                    :max="20"
                    @change="value => updateNumericField(config.potion, 'maxTriggersPerSecond', value, 1, 20)"
                  />
                  <span class="unit">次</span>
                </el-form-item>
                <el-form-item label="保护冷却">
                  <el-input-number
                    :model-value="config.potion.protectionCooldownMs"
                    :min="1"
                    :step="100"
                    @change="value => updateNumericField(config.potion, 'protectionCooldownMs', value, 1)"
                  />
                  <span class="unit">毫秒</span>
                </el-form-item>
              </el-form>
            </el-collapse-item>
          </el-collapse>
        </el-card>

        <el-card shadow="never" class="section-card combat-module" data-module="auto-flask">
          <template #header>
            <div class="module-header">
              <div class="module-title">
                <strong>自动喝药</strong>
                <el-tooltip
                  content="适用所有带持续时间（底部有黄色进度条）的药剂；瞬回血药请用被动喝药，法师之血常驻位与酊剂请保持关闭。通过药剂栏黄色进度条自动续杯，支持 A/B 组交替轮换，与被动喝药限流相互独立。"
                  placement="top"
                >
                  <el-icon class="module-help" tabindex="0" aria-label="查看自动喝药说明"><QuestionFilled /></el-icon>
                </el-tooltip>
              </div>
              <div class="module-action">
                <span v-if="autoFlaskAlignmentStatus.aligned" class="auto-flask-alignment-status">
                  <i class="auto-flask-alignment-dot" aria-hidden="true" />{{ autoFlaskAlignmentStatus.label }}
                </span>
                <el-button plain @click="calibrationDialogOpen = true">对齐预览 / 校准</el-button>
              </div>
            </div>
          </template>

          <div class="auto-flask-grid">
            <div
              v-for="slot in config.autoFlask.slots"
              :key="slot.index"
              class="auto-flask-slot"
              :class="{ 'is-enabled': slot.enabled }"
            >
              <span class="auto-flask-slot-title">药剂{{ slot.index + 1 }}</span>
              <el-switch
                v-model="slot.enabled"
                :aria-label="`开启药剂${slot.index + 1}自动喝药`"
              />
              <el-select
                v-model="slot.group"
                class="auto-flask-group"
                :aria-label="`药剂${slot.index + 1}续杯策略`"
              >
                <el-option value="independent" label="独立续杯" />
                <el-option value="A" label="A 组轮换" />
                <el-option value="B" label="B 组轮换" />
              </el-select>
            </div>
          </div>

          <div v-if="autoFlaskLoopConflicts.length > 0" class="auto-flask-conflict-alert">
            <el-alert
              type="warning"
              show-icon
              :closable="false"
              :title="`按键 ${autoFlaskLoopConflicts.join(' / ')} 同时在「自动喝药」与「主动触发」中启用，可能产生重复按键，建议按需保留其一`"
            />
          </div>

          <AutoFlaskCalibrationDialog
            v-model="calibrationDialogOpen"
            :calibration="currentAutoFlaskCalibration"
            :alignment-record="currentAutoFlaskAlignmentRecord"
            :slots="config.autoFlask.slots"
            @update:alignment-record="updateAutoFlaskAlignmentRecord"
            @update:calibration="updateAutoFlaskCalibration"
          />
        </el-card>

        <el-card shadow="never" class="section-card combat-module" data-module="active-potion">
          <template #header>
            <div class="module-header">
              <div class="module-title">
                <strong>主动触发</strong>
                <el-tooltip content="开启对应按键开关并启动上方喝药配置后，按各自间隔循环发送按键；仅在游戏窗口位于前台时发送，按住 Alt/Ctrl/Win 时自动暂缓发键以避免误触组合快捷键。" placement="top">
                  <el-icon class="module-help" tabindex="0" aria-label="查看主动触发说明"><QuestionFilled /></el-icon>
                </el-tooltip>
              </div>
            </div>
          </template>

          <div class="loop-list">
            <div v-for="(item, index) in config.loop.items" :key="item.id" class="loop-row">
              <el-switch v-model="item.enabled" />
              <KeyCaptureInput v-model="item.key" mode="action" placeholder="选择按键" class="loop-key" />
              <span class="unit">间隔</span>
              <el-input-number
                :model-value="item.intervalMs"
                :min="100"
                :step="100"
                @change="value => updateNumericField(item, 'intervalMs', value, 100)"
              />
              <span class="unit">毫秒</span>
              <span class="interval-seconds">约 {{ formatIntervalSeconds(item.intervalMs) }}</span>
              <el-button :icon="Delete" circle size="small" @click="removeLoopItem(index)" />
            </div>
            <div class="loop-add-row">
              <el-button @click="addLoopItem">添加按键</el-button>
              <el-button
                v-if="config.loop.items.length === 0"
                plain
                type="primary"
                @click="fillUtilityFlaskLoopTemplate"
              >
                填入 2~5 功能药循环模板
              </el-button>
            </div>
          </div>
        </el-card>
      </template>

      <template v-else-if="activeTab === 'portal'">
        <el-card shadow="never" class="section-card combat-module" data-module="portal">
          <template #header>
            <div class="module-header">
              <div class="module-title">
                <strong>一键回城</strong>
                <el-tooltip content="在游戏内按全局触发快捷键发送开启传送门按键，等待指定时间后点击配置位置；仅在游戏窗口位于前台且非安全区时生效（城镇、藏身处等安全区自动跳过；Client.txt 未就绪时保持可用）。" placement="top">
                  <el-icon class="module-help" tabindex="0" aria-label="查看一键回城说明"><QuestionFilled /></el-icon>
                </el-tooltip>
              </div>
            </div>
          </template>
          <div v-if="combatStore.portalLastError" class="module-error configuration-correction-alert">
            <el-alert type="error" :title="combatStore.portalLastError" show-icon :closable="false" />
            <el-button v-if="portalCorrectionIssue" type="warning" plain @click="openCombatCorrection(CONFIGURATION_ACTIONS.portal, combatStore.portalLastFailure)">
              重新配置
            </el-button>
          </div>
          <el-form label-width="150px" label-position="left">
            <el-form-item label="全局触发快捷键">
              <KeyCaptureInput :model-value="shortcuts.portal" @change="saveShortcut('portal', $event)" />
            </el-form-item>
            <el-form-item label="游戏内开启传送门键">
              <KeyCaptureInput v-model="config.portal.openKey" mode="action" class="short-input" />
            </el-form-item>
            <el-form-item label="传送门点击位置">
              <div class="position-row">
                <CoordinateConfigurationField
                  class="combat-coordinate-field"
                  :model-value="config.portal.clickPoint"
                  :loading="pickingTarget === 'portal'"
                  :disabled="Boolean(pickingTarget) && pickingTarget !== 'portal'"
                  @update:model-value="config.portal.clickPoint = $event"
                  @pick="pickCoordinate('portal')"
                />
                <el-button
                  plain
                  :loading="autoLocatingTarget === 'portal'"
                  :disabled="Boolean(pickingTarget)"
                  @click="autoLocatePortalCenter"
                >取屏幕中心</el-button>
              </div>
            </el-form-item>
            <el-form-item label="开启后等待">
              <el-input-number
                :model-value="config.portal.waitMs"
                :min="0"
                :step="100"
                @change="value => updateNumericField(config.portal, 'waitMs', value, 0)"
              />
              <span class="unit">毫秒后点击传送门</span>
            </el-form-item>
          </el-form>
          <CalibrationVisualExample guide-key="combat.portal.position" variant="strip" class="combat-guide" />
        </el-card>
      </template>

      <MapMechanicRollerTab v-else :input-enabled="combatInputEnabled" />
  </PrimaryPageShell>
</template>

<script setup>
import { computed, onActivated, onBeforeUnmount, onDeactivated, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Delete, QuestionFilled } from '@element-plus/icons-vue'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { useCombatStore } from '@/stores/combat'
import { useMapMechanicRollerStore } from '@/stores/mapMechanicRoller'
import { electronApi } from '@/api/electron'
import { stopMapMechanicRoller } from '@/utils/mapMechanicRollerService'
import MapMechanicRollerTab from './MapMechanicRollerTab.vue'
import AutoFlaskCalibrationDialog from './AutoFlaskCalibrationDialog.vue'
import { canUseGameInput, currentServer } from '@/utils/serverContext.js'
import { commitGlobalShortcut } from '@/utils/scriptService'
import {
  findAutoFlaskLoopKeyConflicts,
  formatAutoFlaskAlignmentStatus,
  formatCombatAreaGateStatus,
  getAutoFlaskServerAlignmentRecord,
  getAutoFlaskServerCalibration,
  hasEnabledAutoFlaskSlot,
  hasEnabledPotionResource,
  setAutoFlaskServerAlignment,
  validateAutoFlaskAssist,
  validatePotionAssist
} from '@/utils/combatConfig.js'
import KeyCaptureInput from '@/components/common/KeyCaptureInput.vue'
import KeySequenceCapture from '@/components/common/KeySequenceCapture.vue'
import CalibrationVisualExample from '@/components/configuration/CalibrationVisualExample.vue'
import CoordinateConfigurationField from '@/components/configuration/CoordinateConfigurationField.vue'
import { collectCombatConfigurationIssues, CONFIGURATION_ACTIONS, CONFIGURATION_MODULES } from '@/domains/configurationGuide/configurationIssues.js'
import { configurationIssueFromFailure } from '@/domains/configurationGuide/configurationFailures.js'
import { openConfigurationCorrectionGuide } from '@/domains/configurationGuide/configurationCorrection.js'
import {
  sampleCombatPixel,
  startCombatAssist as startCombatAssistService,
  stopCombatAssist,
  syncRunningCombatAssist
} from '@/utils/combatService'
import { estimateOrbSamplePoints, estimatePortalClickPoint } from '../../../shared/poeHudGeometry.js'

const route = useRoute()
const settingsStore = useSettingsStore()
const combatInputEnabled = canUseGameInput('combat')
const combatStore = useCombatStore()
const mechanicRollerStore = useMapMechanicRollerStore()
const VALID_TABS = new Set(['potion', 'portal', 'mechanic'])
const activeTab = ref(VALID_TABS.has(String(route.query?.tab || '')) ? String(route.query.tab) : 'potion')
const page = ref(null)
watch(activeTab, () => page.value?.setScrollTop())
const combatTabs = computed(() => [
  { name: 'potion', label: '喝药', dot: Boolean(combatStore.active), dotTone: 'primary' },
  { name: 'portal', label: '回城' },
  { name: 'mechanic', label: '玩法洗词', dot: Boolean(mechanicRollerStore.enabled || mechanicRollerStore.running), dotTone: 'primary' }
])

function syncActiveTabFromRoute() {
  const normalized = String(route.query?.tab || '')
  if (VALID_TABS.has(normalized)) activeTab.value = normalized
}

watch(() => route.query?.tab, () => {
  syncActiveTabFromRoute()
})

onActivated(() => {
  syncActiveTabFromRoute()
})

const config = reactive(JSON.parse(JSON.stringify(settingsStore.combatAssist)))
const calibrationDialogOpen = ref(false)
const serverId = computed(() => (currentServer.id === 'international' ? 'international' : 'cn'))
const currentAutoFlaskCalibration = computed(() => getAutoFlaskServerCalibration(config.autoFlask, serverId.value))
const currentAutoFlaskAlignmentRecord = computed(() => getAutoFlaskServerAlignmentRecord(config.autoFlask, serverId.value))
const autoFlaskAlignmentStatus = computed(() => formatAutoFlaskAlignmentStatus({
  calibration: currentAutoFlaskCalibration.value,
  alignmentRecord: currentAutoFlaskAlignmentRecord.value
}))
const autoFlaskLoopConflicts = computed(() => findAutoFlaskLoopKeyConflicts(config))
const passiveAdvancedPanels = ref([])
const passiveFrequencySummary = computed(() => (
  `${config.potion.scanIntervalMs}ms · ${config.potion.maxTriggersPerSecond}次/秒 · 冷却${config.potion.protectionCooldownMs}ms`
))
const shortcuts = computed(() => settingsStore.globalShortcuts)
const pickingTarget = ref('')
const autoLocatingTarget = ref('')
const samplingTarget = ref('')
const samples = reactive({})

const combatStatusLabel = computed(() => {
  if (!combatStore.active) return '已停止'
  const areaPauseText = formatCombatAreaGateStatus(combatStore.areaGate)
  if (areaPauseText) return `已开始 · ${areaPauseText}`
  if (combatStore.running && combatStore.protectedMode) return '已开始 · 频率保护'
  return combatStore.anyFocused ? '已开始' : '已开始 · 等待游戏窗口'
})

const combatStatusTagType = computed(() => {
  if (!combatStore.active) return 'info'
  if (combatStore.areaGate?.paused) return 'warning'
  if (combatStore.running && combatStore.protectedMode) return 'warning'
  return 'success'
})

const areaGateBadgeText = computed(() => {
  const gate = combatStore.areaGate || {}
  if (gate.reason === 'player-dead') return '当前：角色已死亡'
  if (gate.reason === 'safe-zone') return gate.areaName ? `当前：安全区（${gate.areaName}）` : '当前：安全区'
  if (gate.reason === 'combat-area') return gate.areaName ? `当前：战斗区（${gate.areaName}）` : '当前：战斗区'
  if (gate.reason === 'loading') return '当前：过图加载中'
  if (gate.reason === 'logout') return '当前：已退回登录/选角'
  if (gate.reason === 'disconnected') return '当前：游戏已断开'
  if (gate.reason === 'log-unavailable') return 'Client.txt 未就绪（保持运行）'
  if (gate.reason === 'area-unknown') return '等待识别区域（保持运行）'
  return ''
})

const areaGateBadgeType = computed(() => {
  const reason = combatStore.areaGate?.reason
  if (reason === 'player-dead' || reason === 'safe-zone' || reason === 'loading' || reason === 'logout' || reason === 'disconnected') return 'warning'
  if (reason === 'combat-area') return 'success'
  return 'info'
})

const combatErrorMessage = computed(() => combatStore.lastError || combatStore.loopLastError)

const potionCorrectionIssue = computed(() => configurationIssueFromFailure({
  moduleId: CONFIGURATION_MODULES.combat,
  actionId: CONFIGURATION_ACTIONS.potion,
  ...combatStore.lastFailure,
  message: combatStore.lastError
}))
const loopCorrectionIssue = computed(() => configurationIssueFromFailure({
  moduleId: CONFIGURATION_MODULES.combat,
  actionId: CONFIGURATION_ACTIONS.loop,
  ...combatStore.loopLastFailure,
  message: combatStore.loopLastError
}))
const activeCorrectionIssue = computed(() => (combatStore.lastError ? potionCorrectionIssue.value : loopCorrectionIssue.value))
const activeCorrectionAction = computed(() => (combatStore.lastError ? CONFIGURATION_ACTIONS.potion : CONFIGURATION_ACTIONS.loop))
const activeCorrectionFailure = computed(() => (combatStore.lastError ? combatStore.lastFailure : combatStore.loopLastFailure))

const portalCorrectionIssue = computed(() => configurationIssueFromFailure({
  moduleId: CONFIGURATION_MODULES.combat,
  actionId: CONFIGURATION_ACTIONS.portal,
  ...combatStore.portalLastFailure,
  message: combatStore.portalLastError
}))

function openCombatCorrection(actionId, failure) {
  openConfigurationCorrectionGuide({
    moduleId: CONFIGURATION_MODULES.combat,
    actionId,
    title: '重新配置战斗辅助',
    failure,
    collect: () => collectCombatConfigurationIssues({ actionId, config: settingsStore.combatAssist })
  })
}

const resources = [
  { key: 'health', label: '生命药剂', channelLabel: '红色分量', component: 'r' },
  { key: 'mana', label: '魔力药剂', channelLabel: '蓝色分量', component: 'b' }
]

let saveTimer = null
let suppressConfigWatch = false
let inFlightSaves = 0
let activeSavePromise = null

function updateNumericField(target, key, value, min = -Infinity, max = Infinity) {
  if (!target || value === null || value === undefined || value === '') return
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return
  const clamped = Math.min(max, Math.max(min, Math.round(parsed)))
  if (target[key] !== clamped) {
    target[key] = clamped
  }
}

function formatIntervalSeconds(ms) {
  const numeric = Number(ms)
  if (!Number.isFinite(numeric) || numeric <= 0) return '0 秒'
  const seconds = parseFloat((numeric / 1000).toFixed(2))
  return `${seconds} 秒`
}

function replaceLocalConfig(source) {
  suppressConfigWatch = true
  Object.assign(config, JSON.parse(JSON.stringify(source)))
  suppressConfigWatch = false
}

watch(() => settingsStore.combatAssist, (next) => {
  // 本地存在待落盘防抖或保存中的编辑时，禁止用异步回包反向覆写正在编辑的表单
  if (suppressConfigWatch || saveTimer != null || inFlightSaves > 0) return
  // 保留本地尚未填按键的临时循环行，同时同步来自仪表盘或配置向导的变更
  const emptyRows = (config.loop?.items || []).filter(item => !String(item?.key || '').trim())
  const merged = JSON.parse(JSON.stringify(next))
  if (emptyRows.length) {
    merged.loop.items = [...(merged.loop.items || []), ...emptyRows.map(row => ({ ...row }))]
  }
  if (JSON.stringify(merged) !== JSON.stringify(config)) {
    replaceLocalConfig(merged)
  }
}, { deep: true })

watch(config, () => {
  if (suppressConfigWatch) return
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    void saveCombatConfig()
  }, 150)
}, { deep: true, flush: 'sync' })

async function flushCombatSave() {
  while (saveTimer != null || activeSavePromise) {
    if (saveTimer != null) {
      clearTimeout(saveTimer)
      saveTimer = null
      await saveCombatConfig()
      continue
    }
    await activeSavePromise
  }
}

onDeactivated(() => { void flushCombatSave() })
onBeforeUnmount(() => { void flushCombatSave() })

async function startCombatAssist() {
  await flushCombatSave()
  return startCombatAssistService()
}

function validateHotToggleCandidate(candidate) {
  if (hasEnabledPotionResource(candidate)) {
    const potionCheck = validatePotionAssist(candidate)
    if (!potionCheck.isValid) return potionCheck.errors[0]
  }
  if (hasEnabledAutoFlaskSlot(candidate)) {
    const autoFlaskCheck = validateAutoFlaskAssist(candidate)
    if (!autoFlaskCheck.isValid) return autoFlaskCheck.errors[0]
  }
  const hasEnabledBlankLoop = (candidate.loop?.items || []).some(item => item.enabled && !String(item.key || '').trim())
  if (hasEnabledBlankLoop) return '请先选择主动触发按键'
  return ''
}

let pendingAlignmentFlush = false

function flushAutoFlaskAlignmentImmediately() {
  pendingAlignmentFlush = false
  if (saveTimer != null) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  void saveCombatConfig({ immediateLocalPersist: true })
}

function commitAutoFlaskAlignmentPatch(patch, { flushImmediately = false } = {}) {
  if (!config.autoFlask) return
  suppressConfigWatch = true
  try {
    config.autoFlask = setAutoFlaskServerAlignment(config.autoFlask, serverId.value, patch)
  } finally {
    suppressConfigWatch = false
  }
  if (flushImmediately) {
    flushAutoFlaskAlignmentImmediately()
    return
  }
  if (!pendingAlignmentFlush) {
    pendingAlignmentFlush = true
    queueMicrotask(() => {
      if (pendingAlignmentFlush) flushAutoFlaskAlignmentImmediately()
    })
  }
}

function updateAutoFlaskAlignmentRecord(nextRecord) {
  commitAutoFlaskAlignmentPatch({ alignmentRecord: nextRecord }, { flushImmediately: false })
}

function updateAutoFlaskCalibration(nextCalibration) {
  commitAutoFlaskAlignmentPatch({ calibration: nextCalibration }, { flushImmediately: true })
}

function saveCombatConfig({ immediateLocalPersist = false } = {}) {
  const run = (async () => {
    inFlightSaves += 1
    try {
      const candidate = JSON.parse(JSON.stringify(config))
      if (combatStore.active) {
        const hotError = validateHotToggleCandidate(candidate)
        if (hotError) {
          replaceLocalConfig(settingsStore.combatAssist)
          ElMessage.warning(`${hotError}，请先完成配置后再开启`)
          return false
        }
      }
      const result = await settingsStore.updateCombatAssist(candidate, { immediateLocalPersist })
      if (!result.success) {
        replaceLocalConfig(settingsStore.combatAssist)
        ElMessage.error(result.error)
        return false
      }
      if (combatStore.active) {
        await syncRunningCombatAssist()
      }
      return true
    } finally {
      inFlightSaves -= 1
      if (activeSavePromise === run) activeSavePromise = null
    }
  })()
  activeSavePromise = run
  return run
}

async function pickCoordinate(target) {
  if (pickingTarget.value) return
  pickingTarget.value = target
  try {
    const result = await electronApi.window.pickScreenCoordinate()
    if (!result || result.canceled) return
    if (result.success === false) throw new Error(result.error?.message || '坐标选取失败')
    if (target === 'portal') config.portal.clickPoint = { x: result.x, y: result.y }
    else config.potion[target].point = { x: result.x, y: result.y }
  } catch (error) {
    ElMessage.error(`选取坐标失败：${error.message}`)
  } finally {
    pickingTarget.value = ''
  }
}

async function samplePixel(resource) {
  samplingTarget.value = resource.key
  try {
    const result = await sampleCombatPixel(config.potion[resource.key].point)
    if (!result?.success) throw new Error(result?.error || '读取失败')
    const value = result.color[resource.component]
    samples[resource.key] = {
      color: result.color,
      value,
      triggered: value < config.potion[resource.key].threshold
    }
  } catch (error) {
    ElMessage.error(`读取颜色失败：${error.message}`)
  } finally {
    samplingTarget.value = ''
  }
}

function suggestedSampleThreshold(resourceKey) {
  const sample = samples[resourceKey]
  if (!sample || sample.value < 100) return null
  const suggested = Math.min(240, Math.max(60, Math.round(sample.value * 0.65)))
  const current = Number(config.potion[resourceKey]?.threshold)
  return Math.abs(suggested - current) >= 15 ? suggested : null
}

function applySuggestedThreshold(resourceKey) {
  const suggested = suggestedSampleThreshold(resourceKey)
  if (suggested === null) return
  config.potion[resourceKey].threshold = suggested
  if (samples[resourceKey]) {
    samples[resourceKey].triggered = samples[resourceKey].value < suggested
  }
}

async function autoLocateOrb(resource) {
  if (autoLocatingTarget.value || pickingTarget.value) return
  autoLocatingTarget.value = resource.key
  try {
    const result = await electronApi.window.getGameClientBounds?.()
    if (!result?.success || !result.clientRect) {
      ElMessage.warning(result?.error?.message || result?.error || '请先启动《流放之路 1》并置于桌面可见状态')
      return
    }
    const points = estimateOrbSamplePoints(result.clientRect)
    const pt = points?.[resource.key]
    if (!pt) {
      ElMessage.warning('游戏窗口尺寸异常，无法自动定位')
      return
    }
    config.potion[resource.key].point = pt
    void electronApi.window.previewCalibration?.({
      mode: 'points',
      title: `${resource.label}自动定位预览`,
      points: [{ x: pt.x, y: pt.y, label: resource.label, color: resource.key === 'health' ? '#ef4444' : '#3b82f6' }],
      durationMs: 2800
    })
    ElMessage.success(`已自动定位${resource.label}检测点 (${pt.x}, ${pt.y})`)
    await samplePixel(resource)
  } catch (error) {
    ElMessage.error(`自动定位失败：${error?.message || error}`)
  } finally {
    autoLocatingTarget.value = ''
  }
}

async function autoLocatePortalCenter() {
  if (autoLocatingTarget.value || pickingTarget.value) return
  autoLocatingTarget.value = 'portal'
  try {
    const result = await electronApi.window.getGameClientBounds?.()
    if (!result?.success || !result.clientRect) {
      ElMessage.warning(result?.error?.message || result?.error || '请先启动《流放之路 1》并置于桌面可见状态')
      return
    }
    const pt = estimatePortalClickPoint(result.clientRect)
    if (!pt) {
      ElMessage.warning('游戏窗口尺寸异常，无法推算屏幕中心位置')
      return
    }
    config.portal.clickPoint = pt
    void electronApi.window.previewCalibration?.({
      mode: 'points',
      title: '传送门点击位置预览',
      points: [{ x: pt.x, y: pt.y, label: '传送门点击点', color: '#10b981' }],
      durationMs: 2800
    })
    ElMessage.success(`已定位游戏窗口中心传送门位置 (${pt.x}, ${pt.y})`)
  } catch (error) {
    ElMessage.error(`定位屏幕中心失败：${error?.message || error}`)
  } finally {
    autoLocatingTarget.value = ''
  }
}

function fillUtilityFlaskLoopTemplate() {
  const now = Date.now()
  const template = [
    { key: '2', intervalMs: 4500 },
    { key: '3', intervalMs: 4800 },
    { key: '4', intervalMs: 5000 },
    { key: '5', intervalMs: 5200 }
  ]
  for (let i = 0; i < template.length; i += 1) {
    config.loop.items.push({
      id: `loop-tpl-${now}-${i + 1}`,
      key: template[i].key,
      intervalMs: template[i].intervalMs,
      enabled: !combatStore.active
    })
  }
  ElMessage.success('已填入 2~5 功能药循环模板，可按实际药剂持续时间微调间隔')
}

function addLoopItem() {
  config.loop.items.push({
    id: `loop-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    key: '',
    intervalMs: 3000,
    enabled: !combatStore.active
  })
}

function removeLoopItem(index) {
  config.loop.items.splice(index, 1)
}

async function saveShortcut(key, value) {
  try {
    await commitGlobalShortcut(key, value)
    ElMessage.success('一键回城快捷键已更新')
  } catch (error) {
    ElMessage.error(error.message)
  }
}
</script>

<style scoped lang="less">
.server-alert {
  margin-bottom: 14px;
}

.module-header, .module-title, .card-title, .module-action, .position-row, .safe-zone-row {
  display: flex;
  align-items: center;
}

.module-header {
  justify-content: space-between;
  gap: 12px 16px;
  flex-wrap: wrap;
  width: 100%;
}

.module-title {
  min-width: 0;
  flex-wrap: wrap;
  gap: 8px;
}

.module-action {
  flex: 0 0 auto;
  gap: 8px;
  margin-left: auto;
}

.safe-zone-row {
  flex-wrap: wrap;
  gap: 10px;
}

.safe-zone-label {
  font-size: 14px;
  color: var(--text-primary);
}

.module-help {
  color: var(--text-secondary);
  cursor: help;
  outline: none;
}

.module-help:hover, .module-help:focus-visible { color: var(--brand-color); }
.position-row { gap: 8px; flex-wrap: wrap; }
.sample-result-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.combat-coordinate-field { width: auto; }
.combat-guide { margin-top: 10px; }
.card-title { justify-content: space-between; width: 100%; }
.resource-grid { margin: 0; }
.resource-grid > .el-col { display: flex; }
.resource-grid .el-card { width: 100%; }
.section-card { margin-bottom: 12px; }
.section-card :deep(.el-card__header) { padding: 10px 16px; }
.section-card :deep(.el-card__body) { padding: 14px 16px; }
.passive-protection-collapse {
  margin-top: 12px;
  border-top: 1px solid var(--border-lighter);
  border-bottom: none;

  :deep(.el-collapse-item__header) {
    background: transparent;
    color: var(--text-secondary);
    font-size: 13px;
    border-bottom: none;
    height: 38px;
  }

  :deep(.el-collapse-item__wrap) {
    background: transparent;
    border-bottom: none;
  }

  :deep(.el-collapse-item__content) {
    padding-top: 6px;
    padding-bottom: 2px;
  }
}

.passive-protection-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;
}

.passive-protection-title {
  font-weight: 500;
  color: var(--text-primary);
}

.passive-protection-summary {
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}

.frequency-form { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.frequency-form :deep(.el-form-item) { margin: 0; display: block; }
.frequency-form :deep(.el-form-item__label) { height: auto; line-height: 1.5; margin-bottom: 4px; }
.frequency-form :deep(.el-input-number) { width: min(150px, 75%); }
.auto-flask-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
}

.auto-flask-slot {
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 12px 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--border-lighter);
  background: var(--bg-secondary);
  transition: border-color 0.16s ease, background-color 0.16s ease;

  &.is-enabled {
    border-color: color-mix(in srgb, var(--brand-color) 40%, var(--border-base));
  }
}

.auto-flask-slot-title {
  font-size: 13px;
  line-height: 1.3;
  font-weight: 500;
  color: var(--text-primary);
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.auto-flask-group {
  width: 100%;
  transition: opacity 0.16s ease;

  :deep(.el-select__wrapper) {
    min-height: 30px;
    padding: 3px 10px;
    font-size: 13px;
  }
}

.auto-flask-slot:not(.is-enabled) .auto-flask-group {
  opacity: 0.62;

  &:hover,
  &:focus-within {
    opacity: 0.92;
  }
}

.auto-flask-conflict-alert {
  margin-top: 10px;
}

.auto-flask-alignment-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}

.auto-flask-alignment-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #22c55e;
  flex: 0 0 auto;
}

.loop-list { display: grid; gap: 10px; }
.loop-row { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.loop-add-row { display: flex; justify-content: flex-start; align-items: center; flex-wrap: wrap; gap: 8px; }
.loop-key { min-width: 110px; }
.loop-row :deep(.el-input-number) { width: 148px; }
.interval-seconds { color: var(--text-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
.module-error { margin-bottom: 12px; }
.configuration-correction-alert { display: flex; align-items: center; gap: 10px; }
.configuration-correction-alert :deep(.el-alert) { min-width: 0; flex: 1; }
.short-input { max-width: 240px; }
.hint, .unit { margin-left: 8px; color: var(--text-secondary); font-size: 12px; }

@media (max-width: 820px) {
  .auto-flask-grid {
    grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
  }
}

@media (max-width: 640px) {
  .module-header { flex-direction: column; align-items: flex-start; }
  .module-action { align-self: flex-end; }
}
</style>
