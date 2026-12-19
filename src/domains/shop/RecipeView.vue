<template>
  <PrimaryPageShell class="recipe-page" help-page-id="recipe">
    <el-row class="app-grid" :gutter="16"><el-col :span="24"><ChaosRecipePanel /></el-col></el-row>
  </PrimaryPageShell>
</template>

<script setup>
import PrimaryPageShell from '@/components/Layout/PrimaryPageShell.vue'
import ChaosRecipePanel from './ChaosRecipePanel.vue'
</script>
