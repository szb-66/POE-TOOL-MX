<template>
  <el-dialog :model-value="modelValue" class="more-features-dialog" width="min(680px, 92vw)" title="更多功能" append-to-body @update:model-value="emit('update:modelValue', $event)">
    <div class="more-toolbar">
      <el-input
        v-model="searchQuery"
        clearable
        size="small"
        class="more-search-input"
        placeholder="搜索功能名称、用途或拼音…"
        aria-label="搜索功能"
      >
        <template #prefix><el-icon><Search /></el-icon></template>
      </el-input>
      <el-button size="small" :loading="restoringDefault" @click="restoreDefaultPlaystyle">
        一键恢复默认玩法包
      </el-button>
    </div>

    <section class="feature-section" aria-labelledby="enabled-feature-heading">
      <h3 id="enabled-feature-heading">已添加功能（{{ filteredEnabledFeatures.length }}）</h3>
      <div v-if="filteredEnabledFeatures.length" class="feature-grid">
        <article
          v-for="feature in filteredEnabledFeatures"
          :key="feature.id"
          class="feature-card is-enabled"
          :class="{ 'is-navigation': feature.navigation }"
          :tabindex="feature.navigation ? 0 : undefined"
          :role="feature.navigation ? 'button' : undefined"
          :aria-label="feature.navigation ? `打开${feature.label}` : `${feature.label}模块`"
          :title="feature.tagline || feature.label"
          @click="openFeature(feature)"
          @keydown.enter.prevent="openFeature(feature)"
          @keydown.space.prevent="openFeature(feature)"
        >
          <el-button class="feature-toggle" circle text type="danger" :loading="pendingId === feature.id" :aria-label="`取消添加${feature.label}`" :title="`取消添加${feature.label}`" @click.stop="removeFeature(feature)"><el-icon><Minus /></el-icon></el-button>
          <el-icon class="feature-icon"><component :is="featureIcons[feature.icon]" /></el-icon>
          <span class="feature-name">{{ feature.label }}</span>
          <small v-if="feature.tagline" class="feature-tagline">{{ feature.tagline }}</small>
        </article>
      </div>
      <el-empty v-else :image-size="42" :description="searchQuery.trim() ? '没有匹配的已添加功能' : '暂无已添加功能'" />
    </section>

    <section class="feature-section" aria-labelledby="disabled-feature-heading">
      <h3 id="disabled-feature-heading">未添加功能（{{ filteredDisabledFeatures.length }}）</h3>
      <div v-if="filteredDisabledFeatures.length" class="feature-grid">
        <article
          v-for="feature in filteredDisabledFeatures"
          :key="feature.id"
          class="feature-card is-disabled"
          :aria-label="`${feature.label}未添加`"
          :title="feature.tagline || feature.label"
        >
          <el-button class="feature-toggle" circle text type="primary" :loading="pendingId === feature.id" :aria-label="`添加${feature.label}`" :title="`添加${feature.label}`" @click.stop="addFeature(feature)"><el-icon><Plus /></el-icon></el-button>
          <el-icon class="feature-icon"><component :is="featureIcons[feature.icon]" /></el-icon>
          <span class="feature-name">{{ feature.label }}</span>
          <small v-if="feature.tagline" class="feature-tagline">{{ feature.tagline }}</small>
        </article>
      </div>
      <el-empty v-else :image-size="42" :description="searchQuery.trim() ? '没有匹配的未添加功能' : '全部功能均已添加'" />
    </section>

    <section v-if="filteredUnsupportedFeatures.length" class="feature-section" aria-labelledby="unsupported-feature-heading">
      <h3 id="unsupported-feature-heading">未适配功能</h3>
      <div class="feature-grid">
        <article v-for="feature in filteredUnsupportedFeatures" :key="feature.id" class="feature-card is-unsupported" aria-disabled="true" :aria-label="`${feature.label}，当前服务器未适配`" :title="feature.unavailableReason">
          <el-icon class="feature-icon"><component :is="featureIcons[feature.icon]" /></el-icon>
          <span class="feature-name">{{ feature.label }}</span>
          <small class="feature-tagline">当前服务器未适配</small>
        </article>
      </div>
    </section>
  </el-dialog>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Box, Coin, Connection, DataAnalysis, DocumentChecked, FirstAidKit, Guide, MapLocation, Minus, Notebook, Operation, Plus, PriceTag, Search, SetUp, ShoppingBag, SuitcaseLine, TrendCharts } from '@element-plus/icons-vue'
import { useFeatureModulesStore } from '@/stores/featureModules'
import { disableFeatureModule, enableFeatureModule, isFeatureRuntimeBusy } from '@/features/featureRuntime.js'
import { DEFAULT_PLAYSTYLE_PACK_IDS, computeDisabledFeatureIdsForPacks } from '@/domains/onboarding/onboardingModel.js'
import { applyPlaystylePacks } from '@/domains/onboarding/onboardingStore.js'

const props = defineProps({ modelValue: { type: Boolean, default: false } })
const emit = defineEmits(['update:modelValue'])
const router = useRouter()
const featureStore = useFeatureModulesStore()
const pendingId = ref('')
const restoringDefault = ref(false)
const searchQuery = ref('')
const featureIcons = { Box, Coin, Connection, DataAnalysis, DocumentChecked, FirstAidKit, Guide, MapLocation, Notebook, Operation, PriceTag, SetUp, ShoppingBag, SuitcaseLine, TrendCharts }

watch(() => props.modelValue, (open) => {
  if (!open) searchQuery.value = ''
})

function matchesQuery(feature, q) {
  if (!q) return true
  const needle = q.toLowerCase()
  if (String(feature.label || '').toLowerCase().includes(needle)) return true
  if (String(feature.tagline || '').toLowerCase().includes(needle)) return true
  if (String(feature.id || '').toLowerCase().includes(needle)) return true
  return Array.isArray(feature.keywords) && feature.keywords.some(kw => String(kw || '').toLowerCase().includes(needle))
}

const filteredEnabledFeatures = computed(() => {
  const q = searchQuery.value.trim()
  return featureStore.enabledFeatures.filter(feature => matchesQuery(feature, q))
})

const filteredDisabledFeatures = computed(() => {
  const q = searchQuery.value.trim()
  return featureStore.disabledFeatures.filter(feature => matchesQuery(feature, q))
})

const filteredUnsupportedFeatures = computed(() => {
  const q = searchQuery.value.trim()
  return featureStore.unsupportedFeatures.filter(feature => matchesQuery(feature, q))
})

function openFeature(feature) {
  if (!featureStore.isEnabled(feature.id) || !feature.navigation || !feature.route) return
  emit('update:modelValue', false)
  void router.push(feature.route)
}

async function removeFeature(feature) {
  if (pendingId.value) return
  pendingId.value = feature.id
  try {
    if (await isFeatureRuntimeBusy(feature.id)) {
      try {
        await ElMessageBox.confirm(`${feature.label}正在运行。取消添加会立即安全停止相关任务，是否继续？`, `停止并取消添加${feature.label}`, { type: 'warning', confirmButtonText: '停止并取消添加', cancelButtonText: '取消' })
      } catch { return }
    }
    const result = await disableFeatureModule(feature.id, { store: featureStore, router })
    if (!result.success) ElMessage.error(`${feature.label}停用失败：${result.error}`)
  } finally { pendingId.value = '' }
}

async function addFeature(feature) {
  if (pendingId.value || !featureStore.isSupported(feature.id)) return
  pendingId.value = feature.id
  try {
    const result = await enableFeatureModule(feature.id, { store: featureStore })
    if (!result.success) return ElMessage.error(`${feature.label}添加失败：${result.warnings.join('；')}`)
    if (result.warnings.length) ElMessage.warning(`${feature.label}已添加；${result.warnings.join('；')}`)
  } finally { pendingId.value = '' }
}

async function restoreDefaultPlaystyle() {
  if (restoringDefault.value || pendingId.value) return
  const targetDisabled = computeDisabledFeatureIdsForPacks(DEFAULT_PLAYSTYLE_PACK_IDS, featureStore.catalog, {
    isSupported: id => featureStore.isSupported(id)
  })
  const busyFeatures = []
  for (const id of targetDisabled) {
    if (featureStore.isEnabled(id) && await isFeatureRuntimeBusy(id)) {
      const feature = featureStore.catalog.find(item => item.id === id)
      if (feature) busyFeatures.push(feature.label)
    }
  }
  try {
    const message = busyFeatures.length
      ? `将恢复为「日常刷图推荐」默认侧边栏组合，并安全停止正在运行的：${busyFeatures.join('、')}。是否继续？`
      : '将侧边栏恢复为「日常刷图推荐」默认核心功能组合（其余功能可随时重新添加），是否继续？'
    await ElMessageBox.confirm(message, '恢复默认玩法包', {
      type: busyFeatures.length ? 'warning' : 'info',
      confirmButtonText: '恢复默认',
      cancelButtonText: '取消'
    })
  } catch {
    return
  }

  restoringDefault.value = true
  try {
    const result = await applyPlaystylePacks(DEFAULT_PLAYSTYLE_PACK_IDS, { featureStore, router })
    if (result.warnings.length) {
      ElMessage.warning(result.warnings.join('；'))
    } else {
      ElMessage.success('已恢复为「日常刷图推荐」默认功能组合')
    }
  } finally {
    restoringDefault.value = false
  }
}
</script>

<style scoped lang="less">
.more-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 16px;
}

.more-search-input {
  flex: 1 1 auto;
}

.feature-section + .feature-section { margin-top: 20px; }
.feature-section h3 { margin: 0 0 10px; color: var(--text-secondary); font-size: 13px; font-weight: 500; }
.feature-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(132px, 1fr)); gap: 10px; }
.feature-card {
  position: relative;
  display: flex;
  min-height: 104px;
  padding: 12px 10px 10px;
  box-sizing: border-box;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid var(--border-base);
  border-radius: 10px;
  color: var(--text-primary);
  background: var(--surface-2, var(--bg-secondary));
  text-align: center;
  cursor: default;
  transition: border-color .15s ease, background-color .15s ease, transform .15s ease;
}
.feature-card.is-enabled.is-navigation { cursor: pointer; }
.feature-card.is-enabled.is-navigation:hover { background: var(--surface-hover); transform: translateY(-1px); }
.feature-card:focus-visible { outline: 2px solid var(--brand-color); outline-offset: 2px; }
.feature-card.is-disabled { color: var(--text-secondary); }
.feature-card.is-unsupported { color: var(--text-secondary); opacity: .5; cursor: not-allowed; }
.feature-icon { font-size: 24px; }
.feature-name { font-size: 13px; font-weight: 500; color: inherit; }
.feature-tagline {
  font-size: 11px;
  line-height: 1.35;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.feature-toggle { position: absolute; top: 5px; right: 5px; opacity: 0; transform: scale(.82); transition: opacity .15s ease, transform .15s ease; }
.feature-card:hover .feature-toggle, .feature-card:focus-within .feature-toggle { opacity: 1; transform: scale(1); }
@media (hover: none) { .feature-toggle { opacity: 1; transform: scale(1); } }
:deep(.el-empty) { padding: 8px 0 4px; }
</style>

<style lang="less">
.more-features-dialog .el-dialog__body { max-height: min(68vh, 680px); overflow-y: auto; padding-top: 8px; }
</style>
