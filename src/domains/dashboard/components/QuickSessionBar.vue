<template>
  <section
    v-if="availableItems.length"
    class="quick-session-bar"
    :class="{ 'is-active': hasRunning }"
    aria-label="一键开刷快捷启动台"
  >
    <div class="quick-session-main">
      <div class="quick-session-left">
        <div class="quick-session-heading">
          <span class="session-badge-icon">
            <el-icon><Lightning /></el-icon>
          </span>
          <div class="session-title-copy">
            <strong>一键开刷</strong>
            <span v-if="selectedItems.length" class="session-counter">
              {{ hasRunning ? `运行中 ${runningCount}/${selectedItems.length}` : `已选 ${selectedItems.length} 项伴随` }}
            </span>
            <span v-else class="session-counter">尚未选择伴随组合</span>
          </div>
        </div>

        <div class="session-pills" role="list">
          <template v-if="selectedItems.length">
            <button
              v-for="item in selectedItems"
              :key="item.id"
              type="button"
              role="listitem"
              class="session-pill"
              :class="{
                'is-running': item.running,
                'is-pending-calibration': item.needsCalibration
              }"
              :title="pillTitle(item)"
              @click="handlePillClick(item)"
            >
              <span class="pill-dot" />
              <span class="pill-label">{{ item.label }}</span>
              <span v-if="item.needsCalibration" class="pill-hint">待校准</span>
            </button>
          </template>
          <span v-else class="session-empty-hint">点击右侧“自定义组合”勾选日常刷图伴随</span>
        </div>
      </div>

      <div class="quick-session-actions">
        <el-popover
          trigger="click"
          placement="bottom-end"
          :width="284"
          popper-class="quick-session-popover"
        >
          <template #reference>
            <el-button size="small" plain :icon="Setting" :disabled="busy">
              自定义组合
            </el-button>
          </template>
          <div class="combo-popover">
            <div class="combo-popover-head">
              <strong>刷图伴随组合</strong>
              <span>勾选“一键开刷”时同时启动的模块</span>
            </div>
            <div class="combo-option-list">
              <label
                v-for="item in availableItems"
                :key="item.id"
                class="combo-option"
              >
                <el-checkbox
                  :model-value="item.selected"
                  @change="quickSessionStore.toggleItem(item.id)"
                />
                <div class="combo-option-copy">
                  <div class="combo-option-title">
                    <span>{{ item.label }}</span>
                    <el-tag v-if="item.running" size="small" type="success" effect="plain">运行中</el-tag>
                    <el-tag v-else-if="item.needsCalibration" size="small" type="warning" effect="plain">待校准</el-tag>
                  </div>
                  <p>{{ item.description }}</p>
                </div>
              </label>
            </div>
          </div>
        </el-popover>

        <el-button
          v-if="!allSelectedRunning"
          size="small"
          type="primary"
          :icon="VideoPlay"
          :loading="busy"
          :disabled="!selectedItems.length"
          @click="handleStart"
        >
          {{ hasRunning ? '补启剩余' : '一键开刷' }}
        </el-button>

        <el-button
          v-if="hasRunning"
          size="small"
          type="danger"
          plain
          :icon="SwitchButton"
          :loading="busy"
          @click="handleStop"
        >
          一键收工
        </el-button>
      </div>
    </div>

    <div
      v-if="lastReport?.needsCalibration?.length"
      class="calibration-banner"
      role="status"
    >
      <div class="calibration-banner-head">
        <div class="calibration-banner-title">
          <el-icon><InfoFilled /></el-icon>
          <span>以下模块尚未校准，已自动跳过（其余就绪项照常运行）</span>
        </div>
        <button
          type="button"
          class="banner-close"
          aria-label="关闭提示"
          @click="quickSessionStore.clearReport()"
        >
          <el-icon><Close /></el-icon>
        </button>
      </div>
      <div class="calibration-items">
        <div
          v-for="item in lastReport.needsCalibration"
          :key="item.id"
          class="calibration-item"
        >
          <div class="calibration-item-copy">
            <strong>{{ item.label }}</strong>
            <span>{{ item.reason }}</span>
          </div>
          <el-button
            size="small"
            type="warning"
            plain
            @click="handleCalibrate(item)"
          >
            去校准
          </el-button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
import { storeToRefs } from 'pinia'
import { ElMessage } from 'element-plus'
import { Close, InfoFilled, Lightning, Setting, SwitchButton, VideoPlay } from '@element-plus/icons-vue'
import { useQuickSessionStore } from '@/stores/quickSession'

const quickSessionStore = useQuickSessionStore()
const {
  availableItems,
  selectedItems,
  runningCount,
  hasRunning,
  allSelectedRunning,
  busy,
  lastReport
} = storeToRefs(quickSessionStore)

function pillTitle(item) {
  if (item.running) return `${item.label}：正在运行`
  if (item.needsCalibration) return `${item.label}：${item.issueText}（点击直接去校准）`
  return `${item.label}：已就绪，点击一键开刷即可启动`
}

function handlePillClick(item) {
  if (item.needsCalibration) {
    quickSessionStore.calibrateItem(item.id)
  }
}

function handleCalibrate(item) {
  if (typeof item?.calibrate === 'function') {
    item.calibrate()
  } else {
    quickSessionStore.calibrateItem(item.id)
  }
}

async function handleStart() {
  const report = await quickSessionStore.startSession()
  if (!report) return
  if (report.started.length && !report.needsCalibration.length && !report.failed.length) {
    ElMessage.success(`一键开刷已启动：${report.started.map(item => item.label).join('、')}`)
    return
  }
  if (report.started.length && report.needsCalibration.length) {
    ElMessage.warning(`已启动 ${report.started.map(item => item.label).join('、')}；另有 ${report.needsCalibration.length} 项待校准`)
    return
  }
  if (report.failed.length) {
    ElMessage.error(`部分启动失败：${report.failed.map(item => `${item.label}（${item.error}）`).join('；')}`)
    return
  }
  if (report.needsCalibration.length) {
    ElMessage.info('所选伴随项需要先完成校准，点击下方“去校准”一步引导完成')
    return
  }
  if (report.alreadyRunning.length) {
    ElMessage.info('所选刷图伴随均已在运行中')
  }
}

async function handleStop() {
  const report = await quickSessionStore.stopSession()
  if (!report) return
  if (report.failed.length) {
    ElMessage.error(`部分收工失败：${report.failed.map(item => item.label).join('、')}`)
    return
  }
  if (report.stopped.length) {
    ElMessage.success(`已一键收工：${report.stopped.map(item => item.label).join('、')}`)
  } else {
    ElMessage.info('当前没有需要停止的伴随项')
  }
}
</script>

<style scoped lang="less">
.quick-session-bar {
  margin-bottom: 16px;
  padding: 13px 16px;
  border: 1px solid var(--border-base);
  border-radius: 10px;
  background: var(--surface-1, var(--bg-primary));
  box-shadow: inset 0 1px rgba(255, 255, 255, .025);
  transition: border-color .18s ease;

  &.is-active {
    border-color: color-mix(in srgb, var(--el-color-success) 42%, var(--border-base));
  }
}

.quick-session-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.quick-session-left {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  min-width: 0;
  flex: 1 1 auto;
}

.quick-session-heading {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.session-badge-icon {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--brand-color) 15%, transparent);
  color: var(--brand-color);
  font-size: 17px;
}

.session-title-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;

  strong {
    font-size: 14px;
    line-height: 1.2;
    color: var(--text-primary);
  }
}

.session-counter {
  font-size: 11px;
  color: var(--text-secondary);
  font-family: var(--font-numeric);
}

.session-pills {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.session-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--border-base);
  border-radius: 999px;
  background: var(--surface-2, var(--el-fill-color-light));
  color: var(--text-regular);
  font: inherit;
  font-size: 12px;
  line-height: 1.3;
  cursor: default;
  transition: border-color .15s ease, background-color .15s ease, color .15s ease;

  &.is-running {
    border-color: color-mix(in srgb, var(--el-color-success) 45%, transparent);
    background: color-mix(in srgb, var(--el-color-success) 10%, var(--surface-2));
    color: var(--text-primary);

    .pill-dot {
      background: var(--el-color-success);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--el-color-success) 20%, transparent);
    }
  }

  &.is-pending-calibration {
    border-color: color-mix(in srgb, var(--el-color-warning) 42%, transparent);
    background: color-mix(in srgb, var(--el-color-warning) 8%, var(--surface-2));
    cursor: pointer;

    .pill-dot {
      background: var(--el-color-warning);
    }

    &:hover {
      border-color: var(--el-color-warning);
      color: var(--text-primary);
    }
  }
}

.pill-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-secondary);
  opacity: .75;
}

.pill-hint {
  font-size: 11px;
  color: var(--el-color-warning);
}

.session-empty-hint {
  font-size: 12px;
  color: var(--text-secondary);
}

.quick-session-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.quick-session-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.calibration-banner {
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--el-color-warning) 35%, var(--border-base));
  border-radius: 8px;
  background: color-mix(in srgb, var(--el-color-warning) 7%, var(--surface-2));
}

.calibration-banner-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.calibration-banner-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-primary);

  .el-icon {
    color: var(--el-color-warning);
  }
}

.banner-close {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;

  &:hover {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
}

.calibration-items {
  display: grid;
  gap: 6px;
}

.calibration-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 10px;
  border-radius: 6px;
  background: var(--surface-1, var(--bg-primary));
  border: 1px solid var(--border-lighter, var(--border-base));
}

.calibration-item-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;

  strong {
    font-size: 12px;
    color: var(--text-primary);
  }

  span {
    font-size: 12px;
    color: var(--text-secondary);
  }
}

.combo-popover-head {
  margin-bottom: 10px;

  strong {
    display: block;
    font-size: 13px;
    color: var(--text-primary);
  }

  span {
    display: block;
    margin-top: 2px;
    font-size: 11px;
    color: var(--text-secondary);
  }
}

.combo-option-list {
  display: grid;
  gap: 6px;
}

.combo-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 8px;
  border: 1px solid var(--border-lighter, var(--border-base));
  border-radius: 6px;
  background: var(--surface-2, var(--bg-secondary));
  cursor: pointer;
  transition: border-color .15s ease;

  &:hover {
    border-color: var(--control-hover-border, var(--brand-color));
  }
}

.combo-option-copy {
  min-width: 0;
  flex: 1;

  p {
    margin: 2px 0 0;
    font-size: 11px;
    line-height: 1.4;
    color: var(--text-secondary);
  }
}

.combo-option-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}
</style>
