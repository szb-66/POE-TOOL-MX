<template>
  <el-popover
    placement="bottom-end"
    :width="400"
    trigger="click"
    popper-class="challenge-pref-popover"
  >
    <template #reference>
      <el-button size="small" class="pref-trigger-btn">
        <el-icon><SlidersIcon /></el-icon>
        <span>{{ isEn ? 'Preferences' : '玩法偏好' }}</span>
        <span v-if="store.preferenceCount > 0" class="pref-count">{{ store.preferenceCount }}</span>
      </el-button>
    </template>

    <div class="pref-panel">
      <div class="pref-panel__head">
        <div class="pref-panel__title-wrap">
          <span class="pref-panel__title">{{ isEn ? 'Mechanic Preferences' : '多选玩法锁定 / 排除' }}</span>
          <span v-if="store.hasPendingPreferenceChanges" class="pref-panel__pending">
            {{ isEn ? 'Apply via Re-order' : '重排顺序后生效' }}
          </span>
        </div>
        <el-button
          v-if="store.preferenceCount > 0"
          link
          type="primary"
          size="small"
          @click="store.clearMechanicPreferences()"
        >
          {{ isEn ? 'Reset' : '清空' }}
        </el-button>
      </div>

      <div class="pref-groups">
        <div v-for="group in PREFERENCE_MECHANIC_GROUPS" :key="group.id" class="pref-group">
          <div class="pref-group__title">{{ isEn ? group.labelEn : group.label }}</div>
          <div class="pref-group__rows">
            <div v-for="item in group.items" :key="item.id" class="pref-row">
              <span class="pref-row__label">{{ isEn ? item.labelEn : item.label }}</span>
              <el-radio-group
                size="small"
                :model-value="store.getMechanicPreference(item.id)"
                @update:model-value="(val) => store.setMechanicPreference(item.id, val)"
              >
                <el-radio-button value="preferred">{{ isEn ? 'Lock' : '优先' }}</el-radio-button>
                <el-radio-button value="neutral">{{ isEn ? 'Auto' : '默认' }}</el-radio-button>
                <el-radio-button value="excluded">{{ isEn ? 'Skip' : '排除' }}</el-radio-button>
              </el-radio-group>
            </div>
          </div>
        </div>
      </div>
    </div>
  </el-popover>
</template>

<script setup>
import { computed } from 'vue'
import { Operation as SlidersIcon } from '@element-plus/icons-vue'
import { PREFERENCE_MECHANIC_GROUPS, useChallengesStore } from '@/stores/challenges.js'

const store = useChallengesStore()
const isEn = computed(() => store.lang === 'en')
</script>

<style scoped lang="less">
.pref-trigger-btn {
  .pref-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 16px;
    height: 16px;
    margin-left: 4px;
    padding: 0 4px;
    border-radius: 8px;
    font-size: 11px;
    line-height: 1;
    font-family: var(--font-numeric);
    background: var(--brand-color);
    color: var(--brand-on-color, #ffffff);
  }
}

.pref-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pref-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border-lighter);
}

.pref-panel__title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.pref-panel__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.pref-panel__pending {
  font-size: 11px;
  color: var(--brand-color);
  white-space: nowrap;
}

.pref-groups {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 360px;
  overflow-y: auto;
  padding-right: 4px;
}

.pref-group__title {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  margin-bottom: 6px;
}

.pref-group__rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pref-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 0;
}

.pref-row__label {
  font-size: 13px;
  color: var(--text-primary);
}
</style>
