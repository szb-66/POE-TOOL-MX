<template>
  <div class="configuration-issue-editor">
    <template v-if="currencyKey">
      <CoordinateConfigurationField
        :model-value="settings.currencyPositions[currencyKey]"
        :loading="picking === issue.editorId"
        show-pick-text
        :pick-text="`抓取${currencyLabel}坐标`"
        @update:model-value="saveCurrency"
        @pick="pickPoint('currency')"
      />
      <CalibrationVisualExample :guide-key="issue.editorId" variant="strip" />
    </template>

    <template v-else-if="issue.editorId === 'item.position'">
      <CoordinateConfigurationField
        :model-value="settings.itemPosition"
        :loading="picking === issue.editorId"
        show-pick-text
        pick-text="抓取物品坐标"
        @update:model-value="saveItemPosition"
        @pick="pickPoint('item')"
      />
      <CalibrationVisualExample guide-key="item.position" variant="strip" />
    </template>

    <template v-else-if="issue.editorId === 'essence.item-position'">
      <CoordinateConfigurationField
        :model-value="settings.essenceItemPosition"
        :loading="picking === issue.editorId"
        show-pick-text
        pick-text="抓取精华制作物品坐标"
        @update:model-value="saveEssenceItemPosition"
        @pick="pickPoint('essence-item')"
      />
      <CalibrationVisualExample guide-key="essence.item-position" variant="strip" />
    </template>

    <template v-else-if="issue.editorId === 'essence.action-position'">
      <CoordinateConfigurationField
        :model-value="presets.currentEssencePreset?.essencePosition"
        :loading="picking === issue.editorId"
        show-pick-text
        pick-text="抓取目标精华坐标"
        @update:model-value="saveEssenceActionPosition"
        @pick="pickPoint('essence-action')"
      />
      <CalibrationVisualExample guide-key="essence.position" variant="strip" />
    </template>

    <InventoryGridConfigurationField
      v-else-if="issue.editorId === 'inventory.grid'"
      :inventory="settings.inventory"
      :loading="picking === issue.editorId"
      :auto-locating="autoLocating === 'inventory.grid'"
      show-guide
      show-auto-locate
      @pick="pickInventoryGrid"
      @auto-locate="autoLocateInventoryGrid"
    />

    <TemplateCaptureConfigurationField
      v-else-if="templateDefinition"
      v-bind="templateDefinition"
      show-guide
      @configured="configured"
    />

    <StashTabSelectionSettings
      v-else-if="issue.editorId === 'stash-tab.currency'"
      @configured="configured"
    />

    <template v-else-if="issue.editorId.startsWith('stash-grid.')">
      <StashGridConfigurationField
        v-for="entry in visibleStashCalibrations"
        :key="entry.key"
        :kind="entry.key"
        :label="entry.label"
        :calibration="interfaceStore.stashGridCalibration[entry.key]"
        :loading="picking === `stash-grid.${entry.key}`"
        :auto-locating="autoLocating === `stash-grid.${entry.key}`"
        show-guide
        show-auto-locate
        @pick="pickStashGrid(entry.key)"
        @auto-locate="autoLocateStashGrid(entry.key)"
      />
    </template>

    <div v-else-if="issue.editorId === 'junfeng.grid'" class="configuration-issue-editor__row">
      <StashGridConfigurationField
        kind="junfeng"
        label="12×11 奖励网格"
        :calibration="junfeng.settings.gridRegion"
        :loading="picking === issue.editorId"
        show-guide
        @pick="pickJunfengGrid"
      />
    </div>

    <AccountLeagueConfigurationField
      v-else-if="issue.editorId === 'account.poe-cn' || issue.editorId === 'account.league'"
      @configured="configured"
    />

    <div v-else-if="shortcutEditorMeta" class="shortcut-issue-editor">
      <el-form label-width="120px" label-position="left">
        <el-form-item :label="shortcutEditorMeta.label">
          <KeyCaptureInput
            :model-value="settings.globalShortcuts[shortcutEditorMeta.key]"
            :placeholder="shortcutEditorMeta.placeholder"
            @change="saveShortcutIssue"
          />
        </el-form-item>
      </el-form>
      <p class="shortcut-issue-editor__hint">{{ shortcutEditorMeta.hint }}</p>
    </div>

    <div v-else-if="issue.editorId === 'map-tracker.client-log'" class="configuration-issue-editor__row">
      <el-button :loading="picking === issue.editorId" @click="enableClientLog">自动检测并启用</el-button>
      <el-button :loading="picking === issue.editorId" @click="selectClientLog">选择 Client.txt</el-button>
    </div>

    <ShopStashTabConfigurationField
      v-else-if="issue.editorId === 'shop.stash-tabs'"
      :tabs="chaos.supportedTabs"
      :selected-tab-ids="chaos.settings.selectedTabIds"
      :league="chaos.league"
      :loading="chaos.busy"
      @update:selected-tab-ids="saveShopTabs"
      @update-folder="saveShopFolder"
      @refresh="loadShopTabs"
    />

    <div v-else-if="issue.editorId.startsWith('combat.')" class="combat-editor">
      <template v-if="issue.editorId === 'combat.potion' || issue.editorId.startsWith('combat.potion.') || issue.editorId === 'combat.items'">
        <el-card v-for="resource in visibleCombatResources" :key="resource.key" shadow="never">
          <template #header>
            <div class="configuration-issue-editor__row">
              <strong>{{ resource.label }}</strong>
              <el-switch
                :model-value="combatDraft.potion[resource.key].enabled"
                @change="value => saveCombatResource(resource.key, { enabled: value })"
              />
            </div>
          </template>
          <el-form label-width="100px" label-position="left">
            <el-form-item label="检测坐标">
              <div class="configuration-issue-editor__row">
                <CoordinateConfigurationField
                  :model-value="combatDraft.potion[resource.key].point"
                  :loading="picking === `combat.${resource.key}`"
                  show-pick-text
                  pick-text="手动抓取"
                  @update:model-value="value => saveCombatResource(resource.key, { point: value })"
                  @pick="pickCombatPoint(resource.key)"
                />
                <el-button
                  type="primary"
                  plain
                  :loading="autoLocating === `combat.${resource.key}`"
                  :disabled="Boolean(picking)"
                  @click="autoLocateCombatOrb(resource.key)"
                >
                  按游戏窗口自动定位并预览
                </el-button>
              </div>
            </el-form-item>
            <el-form-item label="按键序列">
              <KeySequenceCapture
                :model-value="combatDraft.potion[resource.key].keys"
                @update:model-value="value => saveCombatResource(resource.key, { keys: value })"
              />
            </el-form-item>
          </el-form>
          <CalibrationVisualExample
            :guide-key="`combat.potion.${resource.key}`"
            variant="strip"
            class="combat-editor__guide"
          />
        </el-card>
      </template>

      <template v-if="issue.editorId === 'combat.loop' || issue.editorId.startsWith('combat.loop.') || issue.editorId === 'combat.items'">
        <div v-for="(item, index) in combatDraft.loop.items" :key="item.id" class="combat-loop-row">
          <el-switch :model-value="item.enabled" @change="value => saveLoopItem(index, { enabled: value })" />
          <KeyCaptureInput
            :model-value="item.key"
            mode="action"
            placeholder="选择按键"
            @change="value => saveLoopItem(index, { key: value })"
          />
          <el-input-number
            :model-value="item.intervalMs"
            :min="100"
            :step="100"
            @change="value => saveLoopItem(index, { intervalMs: value })"
          />
          <span>毫秒</span>
          <el-button text type="danger" @click="removeLoopItem(index)">删除</el-button>
        </div>
        <el-button type="primary" plain @click="addLoopItem">添加主动触发按键</el-button>
      </template>

      <template v-if="issue.editorId === 'combat.auto-flask' || issue.editorId.startsWith('combat.auto-flask.')">
        <el-alert
          type="info"
          show-icon
          :closable="false"
          title="请前往「刷图 → 喝药 → 自动喝药」为已启用的药剂槽位补齐触发按键"
        />
      </template>

      <template v-if="issue.editorId.startsWith('combat.portal')">
        <el-form label-width="130px" label-position="left">
          <el-form-item label="开启传送门按键">
            <KeyCaptureInput
              :model-value="combatDraft.portal.openKey"
              mode="action"
              @change="value => saveCombatPortal({ openKey: value })"
            />
          </el-form-item>
          <el-form-item label="传送门点击位置">
            <div class="configuration-issue-editor__row">
              <CoordinateConfigurationField
                :model-value="combatDraft.portal.clickPoint"
                :loading="picking === 'combat.portal'"
                show-pick-text
                pick-text="手动抓取"
                @update:model-value="value => saveCombatPortal({ clickPoint: value })"
                @pick="pickCombatPoint('portal')"
              />
              <el-button
                type="primary"
                plain
                :loading="autoLocating === 'combat.portal'"
                :disabled="Boolean(picking)"
                @click="autoLocatePortalPoint"
              >
                按游戏窗口自动定位并预览
              </el-button>
            </div>
          </el-form-item>
        </el-form>
        <CalibrationVisualExample guide-key="combat.portal.position" variant="strip" />
      </template>
    </div>

    <el-alert
      v-else-if="issue.editorId === 'preset.items.batch-scan'"
      title="请关闭引导，在制作页的背包批量制作区域点击“扫描背包”"
      description="扫描前请自行在游戏中打开角色背包和通货页面。"
      type="warning"
      :closable="false"
      show-icon
    />

    <div v-else-if="issue.editorId === 'preset.items.batch-categories'" class="batch-category-editor">
      <el-checkbox-group :model-value="selectedBatchCategoryIds" @change="saveBatchCategories">
        <el-checkbox v-for="category in batchCategories" :key="category.id" :value="category.id">
          {{ category.label }}（{{ category.count }}）
        </el-checkbox>
      </el-checkbox-group>
      <el-alert
        v-if="!batchCategories.length"
        title="当前扫描没有可选物品类别"
        description="请关闭引导，返回制作页重新扫描背包。"
        type="warning"
        :closable="false"
        show-icon
      />
    </div>

    <div v-else-if="issue.editorId === 'preset.items'" class="preset-editor">
      <PresetSelector type="item" />
      <ModuleTwo />
      <ModuleEldritch />
      <ModuleThree />
    </div>

    <div v-else-if="issue.editorId === 'preset.map'" class="preset-editor">
      <div class="configuration-issue-editor__row">
        <el-radio-group v-model="mapKind">
          <el-radio-button value="atlas">异界地图</el-radio-button>
          <el-radio-button value="heist">契约蓝图</el-radio-button>
        </el-radio-group>
        <PresetSelector :type="mapKind === 'heist' ? 'heist' : 'map'" />
        <el-select v-model="activeMapProfile.method" class="map-method">
          <el-option label="点金石" value="alchemy" />
          <el-option label="混沌石" value="chaos" />
        </el-select>
      </div>
      <MapRollingProfilePanel
        :profile="activeMapProfile"
        :stat-keys="activeMapStatKeys"
        :target-kind="mapKind"
        :title="mapKind === 'heist' ? '契约蓝图属性' : '地图基底'"
        :tooltip="mapKind === 'heist' ? '配置当前契约蓝图目标' : '配置当前地图目标'"
        @update:profile="updateActiveMapProfile"
      />
    </div>

    <template v-else-if="issue.editorId === 'puzzle.inventory-region' || issue.editorId === 'puzzle.atlas-region'">
      <div class="configuration-issue-editor__row">
        <el-button type="primary" :loading="picking === issue.editorId" @click="pickPuzzleRegion">
          {{ issue.editorId === 'puzzle.atlas-region' ? '框选 3×3 海图区' : '框选 6×10 碎片仓库区域' }}
        </el-button>
      </div>
      <CalibrationVisualExample :guide-key="issue.editorId === 'puzzle.atlas-region' ? 'puzzle.atlas' : 'puzzle.inventory'" variant="strip" />
    </template>

    <template v-else-if="issue.editorId.startsWith('puzzle.tab.')">
      <div class="configuration-issue-editor__row">
        <el-button type="primary" :loading="picking === issue.editorId" @click="pickPuzzleTab">
          抓取第 {{ puzzlePage }} 页仓库页签坐标
        </el-button>
      </div>
      <CalibrationVisualExample guide-key="puzzle.inventory" variant="strip" />
    </template>

    <el-alert v-else title="该配置项暂时无法在此处编辑，请关闭引导后前往对应功能页配置。" type="warning" :closable="false" />
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { electronApi } from '@/api/electron'
import { useSettingsStore } from '@/domains/settings/settingsStore'
import { useInterfaceDetectionStore } from '@/stores/interfaceDetection'
import { useChaosRecipeStore } from '@/stores/chaosRecipe'
import { useStashPickupStore } from '@/stores/stashPickup'
import { useJunfengStore } from '@/stores/junfeng'
import { usePuzzleStore } from '@/stores/puzzle'
import { usePresetStore } from '@/stores/preset'
import { useBatchCraftingStore } from '@/stores/batchCrafting'
import { useMapTrackerStore } from '@/stores/mapTracker'
import { CURRENCY_NAMES } from '@/utils/constants'
import { validateInventoryGridRegion } from '../../../shared/inventorySettings.js'
import {
  estimateNativeInventoryGrid,
  estimateOrbSamplePoints,
  estimatePortalClickPoint,
  estimateStashGridRegion
} from '../../../shared/poeHudGeometry.js'
import { updateBagRuntimeConfig } from '@/utils/bagService'
import { commitGlobalShortcut } from '@/utils/scriptService'
import { sampleCombatPixel } from '@/utils/combatService'
import { HEIST_BASE_STATS, MAP_BASE_STATS, createDefaultHeistConfig, createDefaultMapConfig } from '@/utils/mapPresetMigration'
import CalibrationVisualExample from '@/components/configuration/CalibrationVisualExample.vue'
import CoordinateConfigurationField from '@/components/configuration/CoordinateConfigurationField.vue'
import InventoryGridConfigurationField from '@/components/configuration/InventoryGridConfigurationField.vue'
import TemplateCaptureConfigurationField from '@/components/configuration/TemplateCaptureConfigurationField.vue'
import AccountLeagueConfigurationField from '@/components/configuration/AccountLeagueConfigurationField.vue'
import StashGridConfigurationField from '@/components/configuration/StashGridConfigurationField.vue'
import ShopStashTabConfigurationField from '@/components/configuration/ShopStashTabConfigurationField.vue'
import KeyCaptureInput from '@/components/common/KeyCaptureInput.vue'
import KeySequenceCapture from '@/components/common/KeySequenceCapture.vue'
import PresetSelector from '@/components/common/PresetSelector.vue'
import StashTabSelectionSettings from '@/domains/settings/StashTabSelectionSettings.vue'
import ModuleTwo from '@/domains/items/components/ModuleTwo.vue'
import ModuleThree from '@/domains/items/components/ModuleThree.vue'
import ModuleEldritch from '@/domains/items/components/ModuleEldritch.vue'
import MapRollingProfilePanel from '@/domains/map/components/MapRollingProfilePanel.vue'

const props = defineProps({ issue: { type: Object, required: true } })
const emit = defineEmits(['configured', 'refresh'])
const settings = useSettingsStore()
const interfaceStore = useInterfaceDetectionStore()
const chaos = useChaosRecipeStore()
const stashPickup = useStashPickupStore()
const junfeng = useJunfengStore()
const puzzle = usePuzzleStore()
const presets = usePresetStore()
const batchCrafting = useBatchCraftingStore()
const mapTracker = useMapTrackerStore()
const picking = ref('')
const autoLocating = ref('')
const combatDraft = ref(JSON.parse(JSON.stringify(settings.combatAssist)))
const combatResources = [
  { key: 'health', label: '生命药剂' },
  { key: 'mana', label: '魔力药剂' }
]
const visibleCombatResources = computed(() => {
  if (props.issue.editorId.startsWith('combat.potion.health')) {
    return combatResources.filter(item => item.key === 'health')
  }
  if (props.issue.editorId.startsWith('combat.potion.mana')) {
    return combatResources.filter(item => item.key === 'mana')
  }
  return combatResources
})
const SHORTCUT_EDITORS = Object.freeze({
  'shortcut.price-check': {
    key: 'priceCheck',
    label: '查价快捷键',
    placeholder: '建议设置如 Ctrl+D 或 Alt+D',
    hint: '录入后点击底部按钮即可完成，回到游戏将鼠标悬停在物品上按该快捷键即可查价。'
  },
  'shortcut.mechanic-roll-start': {
    key: 'mechanicRollStart',
    label: '洗词启停热键',
    placeholder: '建议设置如 Alt+R 或 F6',
    hint: '录入后可在游戏内靠近保险箱或花园根须展示出玩法卡片时直接按该热键启停（自动全屏定位唯一卡片，不限鼠标位置）。'
  }
})
const shortcutEditorMeta = computed(() => SHORTCUT_EDITORS[props.issue.editorId] || null)
const templateDefinitions = {
  'template.stash-title': { type: 'stashTitle', regionKey: 'stashRegion', label: '仓库标题模板' },
  'template.inventory-title': { type: 'inventoryTitle', regionKey: 'inventoryRegion', label: '背包标题模板' },
  'template.junfeng-reward-title': { type: 'junfengRewardTitle', regionKey: 'junfengRewardRegion', label: '君锋镇奖励标题模板' },
  'template.allflame-receiver-title': { type: 'allflameReceiverTitle', regionKey: 'allflameReceiverRegion', label: '永火接收舱标题模板' },
  'template.bestiary-bookmark': { type: 'bestiaryBookmarkTitle', regionKey: 'bestiaryBookmarkRegion', label: '猎魔笔记识别模板' },
  'template.faustus-merchant-title': { type: 'faustusMerchantTitle', regionKey: 'faustusMerchantRegion', label: '商人面板识别模板' }
}

const currencyKey = computed(() => props.issue.editorId.startsWith('currency.') ? props.issue.editorId.slice('currency.'.length) : '')
const currencyLabel = computed(() => CURRENCY_NAMES[currencyKey.value] || currencyKey.value)
const templateDefinition = computed(() => templateDefinitions[props.issue.editorId] || null)
const visibleStashCalibrations = computed(() => {
  const requested = props.issue.editorId.slice('stash-grid.'.length)
  const entries = [
    { key: 'root', label: '文件夹外仓库网格' },
    { key: 'folder', label: '文件夹内仓库网格' }
  ]
  return requested === 'any' ? entries : entries.filter(entry => entry.key === requested)
})
const puzzlePage = computed(() => Number(props.issue.editorId.split('.').at(-1)))
const mapKind = computed({
  get: () => presets.mapRollingKind === 'heist' ? 'heist' : 'atlas',
  set: value => presets.setMapRollingKind(value)
})
watch([() => presets.currentMapPresetId, () => presets.currentHeistPresetId], () => {
  if (presets.currentMapPreset && !presets.currentMapPreset.map) presets.currentMapPreset.map = createDefaultMapConfig()
  if (presets.currentHeistPreset && !presets.currentHeistPreset.heist) presets.currentHeistPreset.heist = createDefaultHeistConfig()
}, { immediate: true })
const mapConfig = computed(() => presets.currentMapPreset?.map || createDefaultMapConfig())
const heistConfig = computed(() => presets.currentHeistPreset?.heist || createDefaultHeistConfig())
const activeMapProfile = computed(() => mapKind.value === 'heist' ? heistConfig.value : mapConfig.value)
const activeMapStatKeys = computed(() => mapKind.value === 'heist' ? HEIST_BASE_STATS : MAP_BASE_STATS)
function updateActiveMapProfile(nextProfile) {
  if (mapKind.value === 'heist') {
    if (presets.currentHeistPreset) presets.updateCurrentHeistPreset({ heist: nextProfile })
  } else if (presets.currentMapPreset) {
    presets.updateCurrentMapPreset({ map: nextProfile })
  }
}
const batchCategories = computed(() => batchCrafting.categories)
const selectedBatchCategoryIds = computed(() => presets.currentItemPreset?.batchCrafting?.categoryIds || [])

function configured() {
  emit('configured', props.issue.id)
}

function saveBatchCategories(categoryIds) {
  presets.updateCurrentItemPreset({
    batchCrafting: { ...presets.currentItemPreset.batchCrafting, categoryIds }
  })
  configured()
}

function saveCurrency(point) {
  settings.updateCurrencyPosition(currencyKey.value, point)
  configured()
}

function saveItemPosition(point) {
  settings.updateItemPosition(point)
  configured()
}

function saveEssenceItemPosition(point) {
  settings.updateEssenceItemPosition(point)
  configured()
}

function saveEssenceActionPosition(point) {
  presets.updateCurrentEssencePreset({ essencePosition: point })
  configured()
}

async function pickPoint(type) {
  if (picking.value) return
  picking.value = props.issue.editorId
  try {
    const result = await electronApi.window.pickScreenCoordinate()
    if (!result || result.canceled) return
    if (result.success === false) throw new Error(result.error?.message || '坐标选取失败')
    const point = { x: result.x, y: result.y }
    if (type === 'currency') saveCurrency(point)
    else if (type === 'essence-item') saveEssenceItemPosition(point)
    else if (type === 'essence-action') saveEssenceActionPosition(point)
    else saveItemPosition(point)
    ElMessage.success(`已保存坐标 (${point.x}, ${point.y})`)
  } catch (error) {
    ElMessage.error(error?.message || '坐标选取失败')
  } finally {
    picking.value = ''
  }
}

async function pickInventoryGrid() {
  if (picking.value) return
  picking.value = props.issue.editorId
  try {
    const result = await electronApi.window.pickScreenRegion({
      purpose: 'bag-inventory',
      minimumSize: { width: 240, height: 100 },
      captureImage: false
    })
    if (!result || result.canceled) return
    if (result.success === false) throw new Error(result.error?.message || '框选背包网格失败')
    const validation = validateInventoryGridRegion(result.selectedRegion)
    if (!validation.valid || !validation.grid) {
      throw new Error(validation.error || '选区无法换算背包网格，请重新框选')
    }
    const { grid } = validation
    const response = await updateBagRuntimeConfig({
      inventory: { ...settings.inventory, startPos: grid.startPos, slotSize: grid.slotSize, region: grid.region }
    })
    if (!response?.success) throw new Error(response?.error || '保存背包网格失败')
    ElMessage.success(`已框选背包网格：首格 (${grid.startPos.x}, ${grid.startPos.y})，单格 ${grid.slotSize.w}×${grid.slotSize.h}`)
    configured()
  } catch (error) {
    ElMessage.error(error?.message || '框选背包网格失败')
  } finally {
    picking.value = ''
  }
}

async function fetchGameClientRect() {
  const result = await electronApi.window.getGameClientBounds?.()
  if (!result?.success || !result.clientRect) {
    const msg = typeof result?.error === 'string'
      ? result.error
      : (result?.error?.message || '请先启动《流放之路 1》并置于桌面可见状态')
    ElMessage.warning(msg)
    return null
  }
  return result
}

async function autoLocateInventoryGrid(confirmedGrid = null) {
  if (autoLocating.value || picking.value) return
  autoLocating.value = 'inventory.grid'
  try {
    let grid = confirmedGrid
    if (!grid) {
      const bounds = await fetchGameClientRect()
      if (!bounds) return
      grid = estimateNativeInventoryGrid(bounds.clientRect)
      if (!grid) {
        ElMessage.warning('游戏窗口尺寸异常，无法推算原生 12×5 背包网格，请改用手动框选')
        return
      }
    }
    const response = await updateBagRuntimeConfig({
      inventory: { ...settings.inventory, startPos: grid.startPos, slotSize: grid.slotSize, region: grid.region }
    })
    if (!response?.success) throw new Error(response?.error || '保存背包网格失败')
    ElMessage.success(`已保存原生 12×5 背包网格（单格 ${grid.slotSize.w}×${grid.slotSize.h}），可随时点击预览或重新调整`)
    configured()
  } catch (error) {
    ElMessage.error(error?.message || '自动定位背包网格失败')
  } finally {
    autoLocating.value = ''
  }
}

async function autoLocateStashGrid(key, payload = null) {
  if (autoLocating.value || picking.value) return
  autoLocating.value = `stash-grid.${key}`
  try {
    let estimated = payload?.estimated || null
    let scaleFactor = payload?.scaleFactor || 1
    if (!estimated) {
      const bounds = await fetchGameClientRect()
      if (!bounds) return
      estimated = estimateStashGridRegion(bounds.clientRect, key)
      scaleFactor = bounds.scaleFactor || 1
      if (!estimated) {
        ElMessage.warning('游戏窗口尺寸异常，无法推算仓库网格，请改用手动框选')
        return
      }
    }
    interfaceStore.setStashGridCalibration(key, {
      left: estimated.left,
      top: estimated.top,
      right: estimated.right,
      bottom: estimated.bottom,
      scaleFactor,
      capturedAt: new Date().toISOString()
    })
    if (props.issue.moduleId === 'shop' && chaos.settings.enabled) {
      await chaos.syncRuntime()
    }
    ElMessage.success(`已保存${key === 'folder' ? '文件夹内' : '普通'}仓库网格，可随时点击预览或重新调整`)
    configured()
  } catch (error) {
    ElMessage.error(error?.message || '自动定位仓库网格失败')
  } finally {
    autoLocating.value = ''
  }
}

async function autoLocateCombatOrb(resourceKey) {
  if (autoLocating.value || picking.value) return
  autoLocating.value = `combat.${resourceKey}`
  try {
    const bounds = await fetchGameClientRect()
    if (!bounds) return
    const points = estimateOrbSamplePoints(bounds.clientRect)
    const pt = points?.[resourceKey]
    if (!pt) {
      ElMessage.warning('游戏窗口尺寸异常，无法推算采样点，请改用手动抓取')
      return
    }
    await saveCombatResource(resourceKey, { point: pt })
    const label = resourceKey === 'health' ? '生命球采样点' : '魔力球采样点'
    void electronApi.window.previewCalibration?.({
      mode: 'points',
      title: `${label}自动定位预览`,
      points: [{ x: pt.x, y: pt.y, label, color: resourceKey === 'health' ? '#ef4444' : '#3b82f6' }],
      durationMs: 2800
    })
    let sampleSuffix = ''
    try {
      const sample = await sampleCombatPixel(pt)
      if (sample?.success && sample.color) {
        const channel = resourceKey === 'health' ? `红=${sample.color.r}` : `蓝=${sample.color.b}`
        sampleSuffix = `（实测 ${channel}）`
      }
    } catch { /* 游戏未前台时跳过采样 */ }
    ElMessage.success(`已自动定位${label} (${pt.x}, ${pt.y})${sampleSuffix}`)
  } catch (error) {
    ElMessage.error(error?.message || '自动定位检测点失败')
  } finally {
    autoLocating.value = ''
  }
}

async function autoLocatePortalPoint() {
  if (autoLocating.value || picking.value) return
  autoLocating.value = 'combat.portal'
  try {
    const bounds = await fetchGameClientRect()
    if (!bounds) return
    const pt = estimatePortalClickPoint(bounds.clientRect)
    if (!pt) {
      ElMessage.warning('游戏窗口尺寸异常，无法推算传送门点击点')
      return
    }
    await saveCombatPortal({ clickPoint: pt })
    void electronApi.window.previewCalibration?.({
      mode: 'points',
      title: '传送门点击位置预览',
      points: [{ x: pt.x, y: pt.y, label: '传送门点击点', color: '#10b981' }],
      durationMs: 2800
    })
    ElMessage.success(`已自动定位传送门点击位置 (${pt.x}, ${pt.y})`)
  } catch (error) {
    ElMessage.error(error?.message || '自动定位传送门位置失败')
  } finally {
    autoLocating.value = ''
  }
}

async function saveShortcutIssue(value) {
  const meta = shortcutEditorMeta.value
  if (!meta) return
  try {
    const saved = await commitGlobalShortcut(meta.key, value)
    if (saved) {
      ElMessage.success(`${meta.label}已设置为 ${saved}`)
      configured()
    } else {
      ElMessage.info(`${meta.label}已清空`)
      emit('refresh')
    }
  } catch (error) {
    ElMessage.error(error?.message || `设置${meta.label}失败`)
  }
}

async function pickStashGrid(key) {
  if (picking.value) return
  picking.value = `stash-grid.${key}`
  try {
    const result = props.issue.moduleId === 'shop'
      ? await chaos.calibrate(key)
      : await stashPickup.calibrate(key)
    if (!result?.canceled) configured()
  } catch (error) {
    ElMessage.error(error?.message || '仓库网格框选失败')
  } finally {
    picking.value = ''
  }
}

async function pickJunfengGrid() {
  if (picking.value) return
  picking.value = props.issue.editorId
  try {
    const result = await junfeng.calibrateGrid()
    if (!result?.canceled) configured()
  } catch (error) {
    ElMessage.error(error?.message || '奖励网格框选失败')
  } finally {
    picking.value = ''
  }
}

async function loadShopTabs() {
  try {
    await chaos.loadTabs()
    configured()
  } catch (error) {
    ElMessage.error(error?.message || '加载仓库页失败')
  }
}

async function enableClientLog() {
  if (picking.value) return
  picking.value = props.issue.editorId
  try {
    const hasDetect = typeof electronApi.clientEvents.detectLogPath === 'function'
    const result = hasDetect
      ? await electronApi.clientEvents.detectLogPath({ enable: true })
      : await electronApi.clientEvents.updateSettings({ enabled: true })
    if (result?.success === false) throw new Error(result.error?.message || '启用失败')
    await mapTracker.refreshClient()
    const ready = mapTracker.clientStatus.enabled
      && mapTracker.clientStatus.logPath
      && ['started', 'resyncing'].includes(mapTracker.clientStatus.state)
    if (!ready) {
      ElMessage.warning(
        result?.data?.preservedPrevious
          ? '未检测到运行中的游戏客户端，已保留原有日志路径；请先启动游戏或手动选择 Client.txt'
          : '未检测到运行中的游戏客户端，启动游戏后会自动继续定位，或点击「选择 Client.txt」手动指定'
      )
    }
    configured()
  } catch (error) {
    ElMessage.error(error?.message || '启用 Client.txt 监听失败')
  } finally {
    picking.value = ''
  }
}

async function selectClientLog() {
  if (picking.value) return
  picking.value = props.issue.editorId
  try { const result = await electronApi.clientEvents.selectLogFile(); if (result?.success === false) throw new Error(result.error?.message || '选择失败'); await electronApi.clientEvents.updateSettings({ enabled: true }); await mapTracker.refreshClient(); configured() }
  catch (error) { ElMessage.error(error?.message || '选择 Client.txt 失败') }
  finally { picking.value = '' }
}

async function saveShopTabs(values) {
  const result = await chaos.updateSetting('selectedTabIds', values.map(String))
  if (!result?.success) return ElMessage.error(result?.error || '保存仓库页失败')
  configured()
}

function saveShopFolder({ tabId, inFolder }) {
  chaos.updateTabFolderState(tabId, inFolder)
  configured()
}

async function saveCombat(candidate) {
  combatDraft.value = candidate
  const result = await settings.updateCombatAssist(candidate)
  if (!result?.success) {
    combatDraft.value = JSON.parse(JSON.stringify(settings.combatAssist))
    return ElMessage.error(result?.error || '保存战斗辅助配置失败')
  }
  combatDraft.value = JSON.parse(JSON.stringify(settings.combatAssist))
  configured()
}

function saveCombatResource(key, patch) {
  const candidate = JSON.parse(JSON.stringify(combatDraft.value))
  candidate.potion[key] = { ...candidate.potion[key], ...patch }
  return saveCombat(candidate)
}

function saveCombatPortal(patch) {
  const candidate = JSON.parse(JSON.stringify(combatDraft.value))
  candidate.portal = { ...candidate.portal, ...patch }
  return saveCombat(candidate)
}

function saveLoopItem(index, patch) {
  const candidate = JSON.parse(JSON.stringify(combatDraft.value))
  candidate.loop.items[index] = { ...candidate.loop.items[index], ...patch }
  return saveCombat(candidate)
}

function addLoopItem() {
  const candidate = JSON.parse(JSON.stringify(combatDraft.value))
  candidate.loop.items.push({ id: `loop-${Date.now()}`, key: '', intervalMs: 3000, enabled: true })
  combatDraft.value = candidate
}

function removeLoopItem(index) {
  const candidate = JSON.parse(JSON.stringify(combatDraft.value))
  candidate.loop.items.splice(index, 1)
  return saveCombat(candidate)
}

async function pickCombatPoint(target) {
  if (picking.value) return
  picking.value = target === 'portal' ? 'combat.portal' : `combat.${target}`
  try {
    const result = await electronApi.window.pickScreenCoordinate()
    if (!result || result.canceled) return
    if (result.success === false) throw new Error(result.error?.message || '坐标选取失败')
    const point = { x: result.x, y: result.y }
    if (target === 'portal') await saveCombatPortal({ clickPoint: point })
    else await saveCombatResource(target, { point })
  } catch (error) {
    ElMessage.error(error?.message || '坐标选取失败')
  } finally {
    picking.value = ''
  }
}

async function pickPuzzleRegion() {
  if (picking.value) return
  picking.value = props.issue.editorId
  try {
    const result = props.issue.editorId === 'puzzle.atlas-region'
      ? await puzzle.pickAtlasRegion()
      : await puzzle.pickInventoryRegion()
    if (result?.success) configured()
    else if (!result?.canceled) ElMessage.error(result?.error?.message || '框选区域失败')
  } finally {
    picking.value = ''
  }
}

async function pickPuzzleTab() {
  if (picking.value) return
  picking.value = props.issue.editorId
  try {
    const result = await puzzle.pickInventoryTabPoint(puzzlePage.value)
    if (result?.success) configured()
    else if (!result?.canceled) ElMessage.error(result?.error?.message || '抓取页签坐标失败')
  } finally {
    picking.value = ''
  }
}

watch(() => settings.combatAssist, value => {
  combatDraft.value = JSON.parse(JSON.stringify(value))
}, { deep: true })

watch(
  [() => presets.currentItemPreset, () => presets.currentMapPreset, () => presets.currentChartPreset],
  () => {
    presets.savePresets()
    configured()
  },
  { deep: true }
)

onMounted(() => {
  if (props.issue.editorId === 'shop.stash-tabs' && chaos.auth.authenticated && chaos.league) void loadShopTabs()
})

onUnmounted(() => {
  void electronApi.window.closeCalibrationPreview?.()
})
</script>

<style scoped>
.configuration-issue-editor { display: grid; gap: 14px; }
.configuration-issue-editor__row { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.combat-editor, .preset-editor, .batch-category-editor, .shortcut-issue-editor { display: grid; gap: 14px; }
.combat-editor__guide { margin-top: 8px; }
.shortcut-issue-editor__hint { margin: 0; font-size: 12px; color: var(--text-secondary); line-height: 1.5; }
.batch-category-editor :deep(.el-checkbox-group) { display: flex; flex-wrap: wrap; gap: 6px 18px; }
.batch-category-editor :deep(.el-checkbox) { margin-right: 0; }
.combat-loop-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.combat-loop-row :deep(.el-input-number) { width: 130px; }
.map-method { width: 140px; }
</style>
