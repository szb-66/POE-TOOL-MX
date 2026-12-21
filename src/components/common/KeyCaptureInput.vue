<template>
  <div
    ref="root"
    class="key-capture"
    :class="{ capturing, disabled, invalid }"
    :tabindex="disabled ? -1 : 0"
    role="button"
    :aria-label="capturing ? '正在捕获按键' : '点击设置按键'"
    @click="startCapture"
  >
    <span v-if="capturing" class="capture-prompt">请按下按键…</span>
    <span v-else-if="modelValue" class="key-value">{{ modelValue }}</span>
    <span v-else class="placeholder">{{ placeholder }}</span>
    <el-button
      v-if="!capturing && allowEmpty && modelValue"
      link
      type="info"
      size="small"
      class="clear-button"
      aria-label="清空快捷键"
      title="清空快捷键"
      @click.stop="clearValue"
    >清空</el-button>
    <span v-else class="edit-tip">{{ capturing ? 'Esc 取消' : '点击录入' }}</span>
  </div>
</template>

<script setup>
import { onBeforeUnmount, ref } from 'vue'
import { interpretCaptureEvent } from '@/utils/keyCapture'
import { electronApi } from '@/api/electron'

const props = defineProps({
  modelValue: { type: String, default: '' },
  mode: { type: String, default: 'shortcut' },
  placeholder: { type: String, default: '未设置' },
  disabled: { type: Boolean, default: false },
  allowEmpty: { type: Boolean, default: true },
  invalid: { type: Boolean, default: false }
})
const emit = defineEmits(['update:modelValue', 'change'])
const capturing = ref(false)
const root = ref(null)
const activeModifiers = new Set()
let captureSession = 0
let capturePending = false
let captureSuspendedBySelf = false
let isUnmounted = false

function attachCaptureListeners() {
  window.addEventListener('keydown', handleKeydown, true)
  window.addEventListener('keyup', handleKeyup, true)
  window.addEventListener('pointerdown', handleOutsidePointer, true)
  window.addEventListener('blur', handleWindowBlur, true)
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange, true)
  }
}

function detachCaptureListeners() {
  window.removeEventListener('keydown', handleKeydown, true)
  window.removeEventListener('keyup', handleKeyup, true)
  window.removeEventListener('pointerdown', handleOutsidePointer, true)
  window.removeEventListener('blur', handleWindowBlur, true)
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange, true)
  }
}

async function startCapture(event) {
  if (props.disabled) return
  if (capturing.value || capturePending) {
    event?.currentTarget?.focus?.()
    return
  }
  const session = ++captureSession
  capturePending = true
  attachCaptureListeners()
  try {
    await electronApi.shortcut.beginCapture()
  } catch {
    if (session === captureSession) {
      capturePending = false
      capturing.value = false
      activeModifiers.clear()
      detachCaptureListeners()
    }
    return
  }
  if (isUnmounted || session !== captureSession || !capturePending) {
    try {
      await electronApi.shortcut.endCapture()
    } catch {
      /* 忽略取消竞态下的结束录制异常 */
    }
    return
  }
  capturePending = false
  captureSuspendedBySelf = true
  capturing.value = true
  event?.currentTarget?.focus?.()
}

async function stopCapture({ blur = false } = {}) {
  captureSession += 1
  const shouldEndCapture = captureSuspendedBySelf
  capturePending = false
  captureSuspendedBySelf = false
  capturing.value = false
  activeModifiers.clear()
  detachCaptureListeners()
  if (blur) root.value?.blur?.()
  if (shouldEndCapture) {
    try {
      await electronApi.shortcut.endCapture()
    } catch {
      /* 忽略结束录制异常，确保本地录制态已退出 */
    }
  }
}

async function cancelCapture() {
  await stopCapture({ blur: true })
}

function clearValue() {
  if (props.disabled || !props.allowEmpty || capturing.value) return
  emit('update:modelValue', '')
  emit('change', '')
}

function handleOutsidePointer(event) {
  if (!root.value?.contains(event.target)) void cancelCapture()
}

function handleWindowBlur() {
  if (capturing.value || capturePending) void cancelCapture()
}

function handleVisibilityChange() {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && (capturing.value || capturePending)) {
    void cancelCapture()
  }
}

function handleKeyup(event) {
  activeModifiers.delete(event.key)
}

async function handleKeydown(event) {
  if (!capturing.value || props.disabled) return
  event.preventDefault()
  event.stopPropagation()
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) activeModifiers.add(event.key)
  const result = interpretCaptureEvent(event, props.mode, activeModifiers)
  if (result.type === 'cancel') return cancelCapture()
  if (result.type === 'clear' && !props.allowEmpty) return
  if (result.type === 'pending') return
  await stopCapture({ blur: true })
  emit('update:modelValue', result.value)
  emit('change', result.value)
}

onBeforeUnmount(() => {
  isUnmounted = true
  if (capturing.value || capturePending || captureSuspendedBySelf) void stopCapture()
})
</script>

<style scoped lang="less">
.key-capture { min-width: 130px; height: 32px; box-sizing: border-box; padding: 0 10px; display: flex; align-items: center; justify-content: space-between; gap: 10px; border: 1px solid var(--border-base); border-radius: var(--el-border-radius-base); background: var(--surface-2); cursor: pointer; outline: none; transition: background-color .15s ease, border-color .15s ease, box-shadow .15s ease; }
.key-capture:not(.disabled):hover { background: var(--surface-hover); border-color: var(--control-hover-border); }
.key-capture:focus, .key-capture.capturing { border-color: var(--brand-color); }
.key-capture.capturing { box-shadow: 0 0 0 2px var(--el-color-primary-light-8); }
.key-capture.invalid:not(.capturing) { border-color: var(--el-color-danger); background: var(--el-color-danger-light-9); }
.key-capture.disabled { cursor: not-allowed; opacity: .6; }
.key-value { color: var(--el-text-color-primary); font-family: var(--font-numeric); }
.capture-prompt { color: var(--el-color-primary); }
.placeholder { color: var(--el-text-color-placeholder); }
.edit-tip { flex: 0 0 auto; font-size: 11px; color: var(--el-text-color-placeholder); }
.clear-button { flex: 0 0 auto; padding: 0 4px; font-size: 11px; }
.clear-button:hover, .clear-button:focus-visible { color: var(--el-color-danger); }
</style>
