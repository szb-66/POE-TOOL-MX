<template>
  <el-button v-if="running" type="danger" :loading="stopping" @click="stop">停止{{ label }}</el-button>
</template>

<script setup>
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useScriptStore } from '@/stores/script'
import { electronApi } from '@/api/electron.js'

const props = defineProps({
  mode: { type: String, required: true },
  label: { type: String, required: true }
})
const script = useScriptStore()
const running = computed(() => script.isRunning && script.mode === props.mode)
const stopping = ref(false)

async function stop() {
  if (!running.value || stopping.value) return
  stopping.value = true
  try {
    // 仅停止当前制作脚本，避免全局急停中断其他辅助。
    const result = await electronApi.script.stop()
    if (!result?.success) throw new Error(result?.error || '停止失败，请重试')
    if (running.value) script.reset()
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    stopping.value = false
  }
}
</script>
