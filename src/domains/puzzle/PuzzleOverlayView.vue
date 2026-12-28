<template>
  <div class="puzzle-progress-overlay" :class="regionType">
    <div class="progress-label">
      {{ regionType === 'inventory' ? '背包海图' : '海图进度' }}
      <span>{{ completed }} / {{ total }}</span>
    </div>
    <div v-if="regionType === 'inventory'" class="grid inventory-grid">
      <div
        v-for="cell in inventoryCells" :key="cell.index" class="cell"
        :class="{ source: sourceIndex === cell.index, uncertain: cell.slot?.uncertain }"
      >
        <PuzzleGlyph v-if="cell.slot?.occupied" :mask="cell.slot.mask" />
        <span v-if="cell.slot?.occupied">{{ cell.slot.orientation }}°</span>
      </div>
    </div>
    <div v-else class="grid atlas-grid">
      <div
        v-for="cell in atlasCells" :key="cell.index" class="cell"
        :class="{ current: currentIndex === cell.index, completed: cell.index < completed, failed: status === 'error' && currentIndex === cell.index }"
      >
        <PuzzleGlyph v-if="cell.target?.mask" :mask="cell.target.mask" />
        <b>{{ cell.index + 1 }}</b>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { electronApi } from '../../api/electron.js'
import PuzzleGlyph from './PuzzleGlyph.vue'

const route = useRoute()
const snapshot = ref({ status: 'validating', currentIndex: -1, completed: 0, total: 9, targets: [], slots: [] })
const regionType = computed(() => route.query.type === 'inventory' ? 'inventory' : 'atlas')
const completed = computed(() => Number(snapshot.value.completed || 0))
const total = computed(() => Number(snapshot.value.total || 9))
const currentIndex = computed(() => Number(snapshot.value.currentIndex ?? -1))
const status = computed(() => snapshot.value.status)
const sourceIndex = computed(() => snapshot.value.source ? Number(snapshot.value.source.row) * 6 + Number(snapshot.value.source.column) : -1)
const inventoryCells = computed(() => Array.from({ length: 60 }, (_, index) => ({ index, slot: snapshot.value.slots?.[index] || null })))
const atlasCells = computed(() => Array.from({ length: 9 }, (_, index) => ({ index, target: snapshot.value.targets?.[index] || null })))
let removeListener = null
onMounted(() => { removeListener = electronApi.puzzle.onAutoPlacementUpdated(data => { snapshot.value = { ...snapshot.value, ...data } }) })
onUnmounted(() => removeListener?.())
</script>

<style scoped>
.puzzle-progress-overlay {
  position: fixed;
  inset: 0;
  box-sizing: border-box;
  color: #e4d6b9;
  background: rgba(8, 8, 9, 0.14);
  font-family: "Microsoft YaHei UI", "Segoe UI", sans-serif;
}
.grid {
  display: grid;
  width: 100%;
  height: 100%;
}
.inventory-grid {
  grid-template-columns: repeat(6, 1fr);
  grid-template-rows: repeat(10, 1fr);
}
.atlas-grid {
  grid-template-columns: repeat(3, 1fr);
  grid-template-rows: repeat(3, 1fr);
}
.cell {
  position: relative;
  box-sizing: border-box;
  display: grid;
  place-items: center;
  border: 1px solid rgba(132, 96, 55, 0.65);
  color: #cbb990;
  background: rgba(18, 16, 14, 0.24);
}
.cell :deep(svg) {
  width: 46%;
  height: 46%;
}
.cell span,
.cell b {
  position: absolute;
  right: 3px;
  bottom: 2px;
  padding: 0 4px;
  border: 1px solid rgba(132, 96, 55, 0.42);
  border-radius: 0;
  background: rgba(7, 8, 9, 0.86);
  color: #e4d6b9;
  font-family: var(--font-numeric, "Cascadia Mono", "Consolas", monospace);
  font-size: clamp(8px, 1.4vw, 11px);
  font-weight: 700;
  line-height: 1.35;
}
.cell.source,
.cell.current {
  border: 2px solid #ffdc84;
  background: rgba(214, 160, 56, 0.24);
  color: #fff1cc;
  box-shadow: inset 0 0 10px rgba(255, 220, 132, 0.3);
}
.cell.completed {
  border-color: #54b87d;
  background: rgba(44, 118, 72, 0.28);
  color: #8be8b3;
}
.cell.failed {
  border-color: #d9534f;
  background: rgba(180, 48, 44, 0.32);
  color: #ffb4ae;
}
.cell.uncertain {
  border-color: #e69545;
  border-style: dashed;
  color: #ffd099;
}
.progress-label {
  position: fixed;
  z-index: 2;
  top: 4px;
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 14px;
  border: 1px solid #846037;
  border-radius: 0;
  background: url('../priceCheck/art/group.png') center / 100% 100% no-repeat;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.8), inset 0 0 0 1px rgba(255, 220, 132, 0.1);
  color: #fff1cc;
  font-size: 12px;
  font-weight: 700;
  text-shadow: 1px 1px 2px #000;
  white-space: nowrap;
}
.progress-label span {
  color: #a7dca6;
  font-family: var(--font-numeric, "Cascadia Mono", "Consolas", monospace);
  font-weight: 700;
}
</style>
