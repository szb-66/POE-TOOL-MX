<template>
  <div class="atlas-workspace">
    <div v-if="store.loadError" class="atlas-error-state">
      <el-alert :title="store.loadError" type="error" :closable="false" show-icon />
      <el-button type="primary" size="small" @click="store.ensureLoaded()">重试加载</el-button>
    </div>

    <template v-else>
      <AtlasTreeWizardPanel @focus-node="handleFocusNode" />

      <div class="atlas-workspace__canvas">
        <AtlasTreeCanvas
          ref="canvasRef"
          :graph="store.graph"
          :allocated-node-ids="store.allocatedNodeIds"
          :excluded-node-ids="store.excludedNodeIds"
          :variants="store.variants"
          :preferred-variants="store.preferredVariants"
          :variant-market="store.variantMarket"
          :variant-market-loading="store.variantMarketLoading"
          :lang="store.lang"
          :can-undo="store.undoStack.length > 0"
          @toggle-node="handleToggleNode"
          @toggle-exclude-node="handleToggleExcludeNode"
          @clear-excluded="handleClearExcluded"
          @select-variant="handleSelectVariant"
          @apply-market-variant="handleApplyMarketVariant"
          @refresh-market="handleRefreshMarket"
          @undo="store.undo()"
          @clear="store.clearBoard()"
        />
      </div>
    </template>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { useAtlasTreeStore } from '@/stores/atlasTree.js'
import AtlasTreeWizardPanel from './AtlasTreeWizardPanel.vue'
import AtlasTreeCanvas from './AtlasTreeCanvas.vue'

const store = useAtlasTreeStore()
const canvasRef = ref(null)

function handleToggleNode(nodeId) {
  store.toggleNode(nodeId)
}

function handleToggleExcludeNode(nodeId) {
  store.toggleExcludeNode(nodeId)
}

function handleClearExcluded() {
  store.clearExcludedNodes()
}

function handleSelectVariant(nodeId, effectId) {
  store.setVariantEffect(nodeId, effectId)
}

function handleApplyMarketVariant(nodeId) {
  store.applyMarketRecommendedVariant(nodeId)
}

function handleRefreshMarket() {
  void store.loadVariantMarketPrices({ force: true })
}

function handleFocusNode(nodeId) {
  canvasRef.value?.focusNode(nodeId)
}

onMounted(() => {
  void store.ensureLoaded()
})
</script>

<style scoped lang="less">
.atlas-workspace {
  display: flex;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-secondary);
}

.atlas-workspace__canvas {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  height: 100%;
}

.atlas-error-state {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 24px;
}
</style>
