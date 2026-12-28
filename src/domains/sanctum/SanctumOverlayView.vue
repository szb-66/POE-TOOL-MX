<template>
  <div v-if="snapshot" class="sanctum-overlay">
    <svg :viewBox="`0 0 ${snapshot.width} ${snapshot.height}`" preserveAspectRatio="none" aria-label="圣所路线与位置">
      <SanctumMapGraph :rooms="snapshot.rooms" :lines="snapshot.lines" marker-id="sanctum-overlay-arrow" />
      <rect v-if="snapshot.ocrRegion" v-bind="snapshot.ocrRegion" class="ocr-region" />
    </svg>
    <aside class="sanctum-aside">
      <div class="bottom-orn" aria-hidden="true"></div>
      <div class="sanctum-aside-head">
        <b>{{ snapshot.nextRoom ? `推荐下一房：${snapshot.nextRoom}` : '圣所 · 按当前信息评估' }}</b>
      </div>
      <div class="sanctum-aside-body">
        <p v-if="snapshot.reason" class="aside-reason">{{ snapshot.reason }}</p>
        <p v-if="snapshot.avoided" class="aside-avoided">手动避让：{{ snapshot.avoided }}</p>
        <p v-if="snapshot.recognitionMessage" class="aside-note">{{ snapshot.recognitionMessage }}</p>
        <SanctumMapLegend v-if="snapshot.rooms.length" />
        <p v-for="gap in snapshot.unknown" :key="gap" class="aside-unknown">待确认：{{ gap }}</p>
        <small class="aside-footer">{{ stopKey }} 停止 · 鼠标穿透</small>
      </div>
    </aside>
  </div>
</template>
<script setup>
import { serverStorage as localStorage } from '../../../shared/serverStorage.js'
import { onMounted, onUnmounted, ref } from 'vue'
import SanctumMapGraph from './SanctumMapGraph.vue'
import SanctumMapLegend from './SanctumMapLegend.vue'
const snapshot = ref(null), stopKey = ref('全局紧急停止快捷键')
function readStopKey() {
  try { stopKey.value = JSON.parse(localStorage.getItem('settings') || '{}').globalShortcuts?.end || '全局紧急停止快捷键' } catch { stopKey.value = '全局紧急停止快捷键' }
}
let unsubscribe
onMounted(() => { readStopKey(); window.addEventListener('storage', readStopKey); unsubscribe = window.electronAPI?.onSanctumOverlay(value => { snapshot.value = value }) })
onUnmounted(() => { unsubscribe?.(); window.removeEventListener('storage', readStopKey) })
</script>
<style scoped lang="less">
.sanctum-overlay {
  position: fixed;
  inset: 0;
  pointer-events: none;
  color: #e4d6b9;
  font-family: "Microsoft YaHei UI", "Segoe UI", sans-serif;
  font-size: 13px;
}

svg {
  width: 100%;
  height: 100%;
  position: absolute;
}

.ocr-region {
  fill: none;
  stroke: #ffdc84;
  stroke-width: 2.5;
  stroke-dasharray: 6 4;
  vector-effect: non-scaling-stroke;
}

/* 同步浮窗内 SVG 路线图至 PoE 暗金色系（仅作用于游戏内浮窗，不影响主界面交互图） */
.sanctum-overlay :deep(.sanctum-graph) {
  --state-color: #cbb990;

  .completed { --state-color: #d4ad64; }
  .unreachable { --state-color: #e77f87; }
  .unknown { --state-color: #a69885; }
  .recommended { --state-color: #8be8b3; }

  marker path { fill: #8be8b3; }

  .room .card {
    fill: none;
  }
  .room.recommended .card {
    fill: rgba(16, 32, 24, 0.16);
  }

  .next-ring { stroke: #8be8b3; stroke-width: 1.5; }
  .current-ring { stroke: #69d2f0; stroke-width: 2.4; }
  .current-label { fill: #69d2f0; }

  text {
    stroke: #0a0908;
    stroke-width: 4px;
    font-family: "Microsoft YaHei UI", "Segoe UI", sans-serif;
  }

  .detail-label {
    fill: #e4d6b9;
  }
}

.sanctum-aside {
  position: absolute;
  top: 16px;
  left: 16px;
  width: 310px;
  max-width: 340px;
  max-height: 45%;
  overflow: hidden;
  border: 1px solid #846037;
  border-radius: 0;
  background: rgba(10, 10, 11, 0.95);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.85), inset 0 0 0 1px rgba(255, 220, 132, 0.08);
}

.bottom-orn {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 76px;
  background: url('../priceCheck/art/bottom-ornament.png') center bottom / 100% auto no-repeat;
  opacity: 0.55;
  -webkit-mask-image: linear-gradient(to top, rgba(0, 0, 0, 1), transparent);
  mask-image: linear-gradient(to top, rgba(0, 0, 0, 1), transparent);
  pointer-events: none;
}

.sanctum-aside-head {
  position: relative;
  z-index: 1;
  padding: 6px 10px;
  background: url('../priceCheck/art/group.png') center / 100% 100% no-repeat;
  border-bottom: 1px solid #594127;
  color: #ffe581;
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1.35;
  text-shadow: 1px 1px 1px #000;

  b {
    font-weight: 700;
  }
}

.sanctum-aside-body {
  position: relative;
  z-index: 1;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 11.5px;
  line-height: 1.45;
  color: #e4d6b9;
}

.sanctum-aside-body p {
  margin: 0;
}

.aside-reason {
  color: #e4d6b9;
}

.aside-avoided {
  color: #f4c675;
}

.aside-note {
  color: #cbb990;
}

.aside-unknown {
  color: #a69885;
  font-size: 11px;
}

.aside-footer {
  display: block;
  color: #8c8273;
  font-size: 10.5px;
  border-top: 1px solid #3c3022;
  padding-top: 5px;
}

.sanctum-aside :deep(.map-legend) {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  padding: 5px 7px;
  margin: 1px 0;
  border: 1px solid #443525;
  border-radius: 0;
  background: rgba(18, 16, 14, 0.88);
  font-size: 10.5px;
  line-height: 1.4;

  .completed { color: #d4ad64; }
  .unreachable { color: #e77f87; }
  .reachable { color: #cbb990; }
  .recommended { color: #8be8b3; }
  .current { color: #69d2f0; }
  .unknown { color: #a69885; }
}
</style>
