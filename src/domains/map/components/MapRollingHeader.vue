<template>
  <div class="map-header">
    <div class="header-main-row">
      <div class="header-group header-group--config">
        <div class="form-item">
          <label class="form-label">预设</label>
          <PresetSelector :type="presetType" />
        </div>
        <div class="form-item">
          <label class="form-label">洗图方法</label>
          <el-select :model-value="profile.method" class="form-select" @update:model-value="updateMethod">
            <el-option label="点金石" value="alchemy" />
            <el-option label="混沌石" value="chaos" />
          </el-select>
        </div>
      </div>

      <div class="header-group header-group--actions">
        <div class="form-item">
          <label class="form-label">开始</label>
          <KeyCaptureInput
            :model-value="shortcuts.mapStart"
            class="form-input-short"
            @change="$emit('save-shortcut', 'mapStart', $event)"
          />
        </div>
        <div class="form-item">
          <label class="form-label">全局停止</label>
          <KeyCaptureInput
            :model-value="shortcuts.end"
            :allow-empty="false"
            class="form-input-short"
            @change="$emit('save-shortcut', 'end', $event)"
          />
        </div>
        <el-button
          type="primary"
          class="start-button"
          :loading="starting"
          :disabled="startDisabled"
          @click="$emit('start')"
        >
          {{ isCurrentModeRunning ? '运行中' : '启动' }}
        </el-button>
      </div>
    </div>

    <div class="header-options-row">
      <div class="options-group">
        <el-checkbox
          v-if="showCurrencyOptions && profile.method === 'alchemy'"
          :model-value="Boolean(profile.binding?.enabled)"
          size="default"
          @update:model-value="updateBindingEnabled"
        >
          <span class="checkbox-label">使用高阶点金石</span>
        </el-checkbox>

        <div v-if="showCurrencyOptions" class="exalted-control">
          <el-checkbox
            :model-value="Boolean(profile.exalted?.enabled)"
            size="default"
            @update:model-value="updateExaltedEnabled"
          >
            <span class="checkbox-label">
              <img :src="exaltedIcon" alt="崇高石" class="icon-image" />
              崇高石
              <el-tooltip
                content="绝不对黑名单地图消耗崇高石。默认“达标后补满”：仅在词缀与基底全部达标（或白名单放行）后补满 6 词拿额外奖励，不参与下方概率参考计算；“补满冲基底”：无黑名单且必出词缀已出时先补满 6 词再校验基底，仅该模式按 6 词计算概率与上限。"
                placement="top"
              >
                <el-icon class="help-icon"><QuestionFilled /></el-icon>
              </el-tooltip>
            </span>
          </el-checkbox>
          <el-select
            v-if="profile.exalted?.enabled"
            :model-value="exaltedTiming"
            size="small"
            class="exalted-timing-select"
            @update:model-value="updateExaltedTiming"
          >
            <el-option label="达标后补满" value="afterMatch" />
            <el-option label="补满冲基底" value="beforeBase" />
          </el-select>
        </div>

        <el-checkbox
          v-if="showCurrencyOptions"
          :model-value="Boolean(profile.vaal?.enabled)"
          size="default"
          @update:model-value="updateVaalEnabled"
        >
          <span class="checkbox-label">
            <img :src="vaalIcon" alt="瓦尔宝珠" class="icon-image" />
            瓦尔宝珠
          </span>
        </el-checkbox>

        <el-checkbox
          :model-value="Boolean(profile.autoStash)"
          size="default"
          @update:model-value="updateAutoStash"
        >
          <span class="checkbox-label">
            符合条件存仓
            <el-tooltip content="满足当前目标条件后自动存入仓库" placement="top">
              <el-icon class="help-icon"><QuestionFilled /></el-icon>
            </el-tooltip>
          </span>
        </el-checkbox>
      </div>

      <div class="options-divider" aria-hidden="true" />

      <div class="priority-group">
        <span class="priority-label">
          黑白名单优先级
          <el-tooltip
            content="控制同时命中黑名单和白名单时的处理顺序：白名单优先 = 命中白名单无视黑名单、基底与必出词缀直接通过（并跳过瓦尔宝珠）；黑名单优先 = 命中黑名单一律重洗，未命中黑名单时白名单仍无视基底与必出词缀直接通过。"
            placement="top"
          >
            <el-icon class="help-icon"><QuestionFilled /></el-icon>
          </el-tooltip>
        </span>
        <el-radio-group :model-value="listPriority" size="small" @update:model-value="updateListPriority">
          <el-radio-button value="whitelist">白名单优先</el-radio-button>
          <el-radio-button value="blacklist">黑名单优先</el-radio-button>
        </el-radio-group>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { QuestionFilled } from '@element-plus/icons-vue'
import PresetSelector from '@/components/common/PresetSelector.vue'
import KeyCaptureInput from '@/components/common/KeyCaptureInput.vue'
import exaltedIcon from '@/assets/images/crafting-currency/exalted.png'
import vaalIcon from '@/assets/images/瓦尔宝珠.png'

const props = defineProps({
  profile: { type: Object, required: true },
  presetType: { type: String, required: true },
  showCurrencyOptions: { type: Boolean, default: true },
  shortcuts: { type: Object, required: true },
  starting: { type: Boolean, default: false },
  startDisabled: { type: Boolean, default: false },
  isCurrentModeRunning: { type: Boolean, default: false }
})

const emit = defineEmits(['start', 'save-shortcut', 'update:profile'])

function emitProfile(patch) {
  emit('update:profile', { ...props.profile, ...patch })
}

function updateMethod(value) {
  emitProfile({ method: value })
}

function updateBindingEnabled(value) {
  emitProfile({ binding: { ...(props.profile.binding || {}), enabled: Boolean(value) } })
}

function updateExaltedEnabled(value) {
  emitProfile({
    exalted: {
      timing: 'afterMatch',
      ...(props.profile.exalted || {}),
      enabled: Boolean(value)
    }
  })
}

function updateExaltedTiming(value) {
  emitProfile({
    exalted: {
      enabled: false,
      ...(props.profile.exalted || {}),
      timing: value === 'beforeBase' ? 'beforeBase' : 'afterMatch'
    }
  })
}

function updateVaalEnabled(value) {
  emitProfile({ vaal: { ...(props.profile.vaal || {}), enabled: Boolean(value) } })
}

function updateAutoStash(value) {
  emitProfile({ autoStash: Boolean(value) })
}

function updateListPriority(value) {
  emitProfile({
    match: {
      ...(props.profile.match || {}),
      listPriority: value === 'blacklist' ? 'blacklist' : 'whitelist'
    }
  })
}

const exaltedTiming = computed(() => (
  props.profile.exalted?.timing === 'beforeBase' ? 'beforeBase' : 'afterMatch'
))

const listPriority = computed(() => (
  props.profile.match?.listPriority === 'blacklist' ? 'blacklist' : 'whitelist'
))
</script>

<style scoped lang="less">
.map-header {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-bottom: 18px;
  padding: 16px 20px;
  border: 1px solid var(--border-base);
  border-radius: 8px;
  background: var(--bg-primary);
}

.header-main-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
}

.header-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 18px;
}

.form-item {
  display: flex;
  align-items: center;
  gap: 8px;
}

.form-label {
  color: var(--text-secondary);
  font-size: 13px;
  white-space: nowrap;
}

.form-select {
  width: 112px;
}

.form-input-short {
  width: 78px;
}

.start-button {
  min-width: 84px;
}

.header-options-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 18px;
  padding-top: 12px;
  border-top: 1px solid var(--border-base);
}

.options-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 20px;
}

.options-group :deep(.el-checkbox) {
  margin-right: 0;
  height: auto;
}

.exalted-control {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.exalted-timing-select {
  width: 112px;
}

.checkbox-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.icon-image {
  width: 17px;
  height: 17px;
  object-fit: contain;
}

.help-icon {
  margin-left: 2px;
  color: var(--text-secondary);
  font-size: 14px;
}

.options-divider {
  width: 1px;
  height: 20px;
  background: var(--border-base);
}

.priority-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.priority-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--text-secondary);
  font-size: 13px;
  white-space: nowrap;
}

@media (max-width: 960px) {
  .options-divider {
    display: none;
  }
  .priority-group {
    margin-left: 0;
  }
}
</style>
