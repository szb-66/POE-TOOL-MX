<template>
  <template v-for="(cost, index) in costs" :key="cost.resourceId">
    <span v-if="index"> + </span>
    <img v-if="materialIconSrc(cost.resourceId)" :src="materialIconSrc(cost.resourceId)" alt="" />
    {{ cost.amount }}×{{ cost.resourceName }}
  </template>
  <template v-if="!costs.length">无</template>
</template>

<script setup>
import { materialIconSrc } from '../currencyIcons.js'
defineProps({ costs: { type: Array, default: () => [] } })
</script>

<style scoped>
img { width: 18px; height: 18px; vertical-align: middle; object-fit: contain; margin-right: 3px; }
</style>
