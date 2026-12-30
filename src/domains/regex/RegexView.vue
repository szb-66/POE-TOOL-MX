<template>
  <PrimaryPageShell
    ref="page"
    v-model:active-tab="activeTab"
    class="regex-page"
    :tabs="REGEX_TABS"
    help-page-id="regex"
  >

    <template #tabs-extra v-if="international">
      <el-tooltip content="支持英文原版和受管汉化。映射缺失或超过 250 字符时会提示，保留全部条件。" placement="bottom-end">
        <el-button text>国际服匹配说明</el-button>
      </el-tooltip>
    </template>
    <el-row class="app-grid" :gutter="16"><el-col :span="24">
      <VendorRegexPanel v-if="activeTab === 'vendor'" />
      <MapRegexPanel v-else-if="activeTab === 'map'" />
      <BeastRegexPanel v-else />
    </el-col></el-row>
  </PrimaryPageShell>
</template>

<script setup>
import { defineAsyncComponent, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { currentServer } from '../../utils/serverContext.js'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import { readPersistentTab, writePersistentTab } from '@/utils/tabPersistence.js'
import { resolveRegexRouteTab } from '../valuableBases/beastMarketRegex.js'
const international = currentServer.id === 'international'
const BeastRegexPanel = defineAsyncComponent(() => import('./BeastRegexPanel.vue'))
const MapRegexPanel = defineAsyncComponent(() => import('./MapRegexPanel.vue'))
const VendorRegexPanel = defineAsyncComponent(() => import('./VendorRegexPanel.vue'))

const REGEX_TABS = [
  { name: 'vendor', label: '商城' },
  { name: 'map', label: '地图' },
  { name: 'beast', label: '野兽' }
]
const TABS = ['vendor', 'map', 'beast']
const route = useRoute()
const page = ref(null)
const initialRouteTab = resolveRegexRouteTab(route.query?.tab, TABS)
const activeTab = ref(initialRouteTab || readPersistentTab('regexActiveTab', TABS, 'vendor'))
if (initialRouteTab) {
  writePersistentTab('regexActiveTab', initialRouteTab, TABS, 'vendor')
}
watch(() => route.query?.tab, (tab) => {
  const resolved = resolveRegexRouteTab(tab, TABS)
  if (resolved && activeTab.value !== resolved) {
    activeTab.value = resolved
  }
})
watch(activeTab, value => {
  page.value?.setScrollTop()
  activeTab.value = writePersistentTab('regexActiveTab', value, TABS, 'vendor')
})
</script>
