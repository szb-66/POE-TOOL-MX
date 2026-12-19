<template>
  <PrimaryPageShell
    v-model:active-tab="activeTab"
    class="regex-page"
    :tabs="REGEX_TABS"
    help-page-id="regex"
  >

    <el-alert v-if="international" title="国际服正则支持英文原版与当前受管汉化；已应用汉化时使用完整中英文映射。缺少映射或完整表达式超长时会提示，不省略条件。" type="info" :closable="false" class="regex-server-alert" />
    <el-row class="app-grid" :gutter="16"><el-col :span="24">
      <VendorRegexPanel v-if="activeTab === 'vendor'" />
      <MapRegexPanel v-else-if="activeTab === 'map'" />
      <BeastRegexPanel v-else />
    </el-col></el-row>
  </PrimaryPageShell>
</template>

<script setup>
import { currentServer } from '../../utils/serverContext.js'
const international = currentServer.id === 'international'
import { defineAsyncComponent, ref, watch } from 'vue'
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import { readPersistentTab, writePersistentTab } from '@/utils/tabPersistence.js'
const BeastRegexPanel = defineAsyncComponent(() => import('./BeastRegexPanel.vue'))
const MapRegexPanel = defineAsyncComponent(() => import('./MapRegexPanel.vue'))
const VendorRegexPanel = defineAsyncComponent(() => import('./VendorRegexPanel.vue'))

const REGEX_TABS = [
  { name: 'vendor', label: '商城' },
  { name: 'map', label: '地图' },
  { name: 'beast', label: '野兽' }
]
const TABS = ['vendor', 'map', 'beast']
const activeTab = ref(readPersistentTab('regexActiveTab', TABS, 'vendor'))
watch(activeTab, value => { activeTab.value = writePersistentTab('regexActiveTab', value, TABS, 'vendor') })
</script>

<style scoped lang="less">
.regex-server-alert { margin-bottom: 16px; }
</style>
