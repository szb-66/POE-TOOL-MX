<template>
  <div v-if="meta" class="calibration-visual-example" :class="{ 'is-compact': compact }">
    <div class="calibration-visual-example__figure" :aria-label="meta.title" role="img">
      <!-- 1. 统一中文实机参考图渲染位（支持绿框、网格线、精准采样准星与红框禁区） -->
      <div v-if="realVisual" class="calibration-real-title">
        <div
          class="calibration-real-title__frame"
          :style="frameStyle"
        >
          <img :src="realVisual.src" :alt="realVisual.alt" />
          <span
            v-if="realVisual.dontBox"
            class="calibration-real-title__dont"
            :style="realVisual.dontBox"
            :title="meta.dontLabel"
          />
          <span
            v-if="realVisual.doBox"
            class="calibration-real-title__do"
            :class="{ 'has-grid': Boolean(realVisual.grid) }"
            :style="doBoxStyle"
            :title="meta.doLabel"
          />
          <span
            v-if="realVisual.point"
            class="calibration-real-title__point"
            :style="realVisual.point"
            :title="meta.doLabel"
            aria-hidden="true"
          >
            <i class="calibration-real-title__point-dot" />
          </span>
        </div>
        <span class="calibration-real-title__caption">{{ realVisual.caption }}</span>
      </div>

      <!-- 2. 过期赛季：永火接收舱标题（矢量示意） -->
      <svg v-else-if="meta.diagram === 'allflame-receiver-title'" viewBox="0 0 240 132" class="calibration-svg">
        <rect x="12" y="4" width="216" height="124" rx="6" class="svg-panel" />
        <rect x="44" y="10" width="152" height="26" rx="4" class="svg-zone-do" />
        <text x="120" y="27" text-anchor="middle" class="svg-title-text">✓ 永火接收舱顶部标题</text>
        <rect x="22" y="44" width="196" height="76" rx="4" class="svg-zone-dont" />
        <g class="svg-grid-muted">
          <line v-for="c in 7" :key="`ar-c-${c}`" :x1="28 + (184 * c) / 8" y1="50" :x2="28 + (184 * c) / 8" y2="114" />
          <line v-for="r in 3" :key="`ar-r-${r}`" x1="28" :y1="50 + (64 * r) / 4" x2="212" :y2="50 + (64 * r) / 4" />
        </g>
        <text x="120" y="88" text-anchor="middle" class="svg-label-dont">✕ 勿框下方物品格与背景</text>
      </svg>

      <!-- 3. 过期赛季：6×10 碎片仓 / 3×3 海图（矢量示意） -->
      <svg v-else-if="meta.diagram === 'puzzle-inventory' || meta.diagram === 'puzzle-atlas'" viewBox="0 0 240 132" class="calibration-svg">
        <rect x="20" y="4" width="200" height="124" rx="6" class="svg-panel" />
        <rect x="28" y="10" width="184" height="18" rx="3" class="svg-zone-dont" />
        <text x="120" y="22" text-anchor="middle" class="svg-label-dont-sm">✕ 顶部页签与外围装饰边框</text>
        <rect x="28" y="34" width="184" height="84" rx="3" class="svg-zone-do" />
        <g class="svg-grid-do">
          <line v-for="c in (meta.diagram === 'puzzle-atlas' ? 2 : 5)" :key="`pg-c-${c}`" :x1="28 + (184 * c) / (meta.diagram === 'puzzle-atlas' ? 3 : 6)" y1="34" :x2="28 + (184 * c) / (meta.diagram === 'puzzle-atlas' ? 3 : 6)" y2="118" />
          <line v-for="r in (meta.diagram === 'puzzle-atlas' ? 2 : 4)" :key="`pg-r-${r}`" x1="28" :y1="34 + (84 * r) / (meta.diagram === 'puzzle-atlas' ? 3 : 5)" x2="212" :y2="34 + (84 * r) / (meta.diagram === 'puzzle-atlas' ? 3 : 5)" />
        </g>
        <rect x="52" y="66" width="136" height="20" rx="10" class="svg-pill-do" />
        <text x="120" y="79" text-anchor="middle" class="svg-pill-text">
          {{ meta.diagram === 'puzzle-inventory' ? '✓ 6×10 碎片仓外框' : '✓ 3×3 海图九格外框' }}
        </text>
      </svg>

      <!-- 4. 圣所地图/状态栏校准（矢量示意） -->
      <svg v-else viewBox="0 0 240 132" class="calibration-svg">
        <rect x="8" y="4" width="224" height="124" rx="6" class="svg-panel" />
        <rect v-if="meta.diagram === 'sanctum-map-group'" x="20" y="12" width="200" height="104" rx="4" class="svg-zone-do" />
        <rect v-else x="20" y="14" width="200" height="44" rx="4" class="svg-zone-do" />
        <rect v-if="meta.diagram !== 'sanctum-map-group'" x="20" y="66" width="200" height="50" rx="4" class="svg-zone-dont" />
        <text x="120" y="40" text-anchor="middle" class="svg-title-text">
          {{ meta.diagram === 'sanctum-map-group' ? '✓ 禁域地图标题/房间/路径' : meta.diagram === 'sanctum-embedded-hud' ? '✓ 地图内金币/坚毅启迪/图标' : '✓ 独立状态栏与禁域入口' }}
        </text>
        <text v-if="meta.diagram !== 'sanctum-map-group'" x="120" y="96" text-anchor="middle" class="svg-label-dont">✕ 勿框悬停浮层或错位布局</text>
      </svg>
    </div>

    <div class="calibration-visual-example__body">
      <div class="calibration-visual-example__title">{{ meta.title }}</div>
      <p class="calibration-visual-example__why">{{ meta.why }}</p>
      <div class="calibration-visual-example__legend">
        <span class="legend-item is-do">{{ meta.doLabel }}</span>
        <span class="legend-item is-dont">{{ meta.dontLabel }}</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { resolveCalibrationGuideMeta } from './calibrationGuideMeta.js'
import stashTitleExample from '@/assets/images/title-calibration/stash-title-example.webp'
import inventoryTitleExample from '@/assets/images/title-calibration/inventory-title-example.webp'
import stashGridRootExample from '@/assets/images/title-calibration/stash-grid-root-example.webp'
import stashGridFolderExample from '@/assets/images/title-calibration/stash-grid-folder-example.webp'
import inventoryGridExample from '@/assets/images/title-calibration/inventory-grid-example.webp'
import stashTabListExample from '@/assets/images/title-calibration/stash-tab-list-example.webp'
import itemPositionExample from '@/assets/images/title-calibration/item-position-example.webp'
import currencyPointExample from '@/assets/images/title-calibration/currency-point-example.webp'
import junfengRewardTitleExample from '@/assets/images/title-calibration/junfeng-reward-title-example.webp'
import junfengGridExample from '@/assets/images/title-calibration/junfeng-grid-example.webp'
import faustusGridExample from '@/assets/images/title-calibration/faustus-grid-example.webp'
import orbHealthExample from '@/assets/images/title-calibration/orb-health-example.webp'
import orbManaExample from '@/assets/images/title-calibration/orb-mana-example.webp'
import portalCenterExample from '@/assets/images/title-calibration/portal-center-example.webp'

const REAL_VISUALS = Object.freeze({
  'stash-title': {
    src: stashTitleExample,
    alt: '流放之路 1 仓库顶部「仓库」标题中文实机示例',
    aspectRatio: '480 / 117',
    doBox: { left: '32.21%', top: '40.24%', width: '35.39%', height: '23.58%' },
    dontBox: { left: '1.19%', top: '73.98%', width: '97.61%', height: '23.58%' },
    caption: '中文实机示例 · 绿框为顶部「仓库」标题牌（国际服英文为 STASH）'
  },
  'inventory-title': {
    src: inventoryTitleExample,
    alt: '流放之路 1 背包顶部「道具」标题中文实机示例',
    aspectRatio: '480 / 117',
    doBox: { left: '32.41%', top: '40.24%', width: '35.39%', height: '23.58%' },
    dontBox: { left: '1.19%', top: '72.36%', width: '97.61%', height: '25.20%' },
    caption: '中文实机示例 · 绿框为顶部「道具」标题牌（国际服英文为 INVENTORY）'
  },
  'stash-grid-root': {
    src: stashGridRootExample,
    alt: '流放之路 1 文件夹外普通仓库页 12×12 网格中文实机示例',
    aspectRatio: '440 / 470',
    maxWidth: '206px',
    doBox: { left: '2.29%', top: '7.57%', width: '95.43%', height: '89.43%' },
    dontBox: { left: '1.22%', top: '1.71%', width: '97.56%', height: '5.00%' },
    grid: { cols: 12, rows: 12 },
    caption: '中文实机示例 · 绿框紧贴普通仓库格子外框（12×12 / 24×24 共用外框）'
  },
  'stash-grid-folder': {
    src: stashGridFolderExample,
    alt: '流放之路 1 文件夹内仓库页 12×12 网格中文实机示例',
    aspectRatio: '440 / 490',
    maxWidth: '198px',
    doBox: { left: '2.29%', top: '11.64%', width: '95.43%', height: '85.75%' },
    dontBox: { left: '1.22%', top: '1.64%', width: '97.56%', height: '9.32%' },
    grid: { cols: 12, rows: 12 },
    caption: '中文实机示例 · 绿框为两排页签下方的文件夹内仓库 12×12 网格'
  },
  'inventory-grid': {
    src: inventoryGridExample,
    alt: '流放之路 1 原生 12×5 背包网格中文实机示例',
    aspectRatio: '460 / 394',
    doBox: { left: '2.40%', top: '49.35%', width: '95.28%', height: '46.36%' },
    dontBox: { left: '4.00%', top: '1.87%', width: '92.40%', height: '45.50%' },
    grid: { cols: 12, rows: 5 },
    caption: '中文实机示例 · 绿框仅框右侧原生 12×5 背包（勿框装备栏与国服小包）'
  },
  'stash-tab-list': {
    src: stashTabListExample,
    alt: '流放之路 1 仓库根目录页签列表区域中文实机示例',
    aspectRatio: '260 / 541',
    maxWidth: '108px',
    doBox: { left: '25.33%', top: '3.53%', width: '56.00%', height: '93.80%' },
    dontBox: { left: '8.67%', top: '1.60%', width: '15.33%', height: '95.35%' },
    caption: '中文实机示例 · 绿框仅框列表「图标 + 名称」内容区，避开边栏与滚动条'
  },
  'item-position': {
    src: itemPositionExample,
    alt: '流放之路 1 通货仓中央待制作装备槽中文实机示例',
    aspectRatio: '440 / 228',
    doBox: { left: '40.24%', top: '14.55%', width: '19.29%', height: '73.64%' },
    point: { left: '49.88%', top: '51.36%' },
    caption: '中文实机示例 · 瞄准通货仓中央待制作装备槽正中心'
  },
  'currency-point': {
    src: currencyPointExample,
    alt: '流放之路 1 通货仓库图标正中心取点中文实机示例',
    aspectRatio: '460 / 120',
    doBox: { left: '13.00%', top: '14.62%', width: '9.00%', height: '34.62%' },
    point: { left: '17.50%', top: '31.92%' },
    caption: '中文实机示例 · 点在目标通货图标正中心（以改造石为例，避开数字角）'
  },
  'junfeng-reward-title': {
    src: junfengRewardTitleExample,
    alt: '流放之路 1 君锋镇异界冒险地图物品收获面板顶部「奖励」标题中文实机示例',
    aspectRatio: '480 / 111',
    doBox: { left: '33.18%', top: '16.13%', width: '33.64%', height: '27.42%' },
    dontBox: { left: '1.87%', top: '66.94%', width: '96.26%', height: '30.65%' },
    caption: '中文实机示例 · 绿框为异界冒险收获面板顶部「奖励」标题牌'
  },
  'junfeng-grid': {
    src: junfengGridExample,
    alt: '流放之路 1 君锋镇异界冒险地图物品收获面板 12×11 网格中文实机示例',
    aspectRatio: '440 / 455',
    maxWidth: '212px',
    doBox: { left: '4.02%', top: '15.45%', width: '91.97%', height: '81.49%' },
    dontBox: { left: '1.93%', top: '1.04%', width: '96.14%', height: '13.73%' },
    grid: { cols: 12, rows: 11 },
    caption: '中文实机示例 · 绿框紧贴收获面板下方 12×11 网格（勿框顶部「奖励」与 -1-）'
  },
  'faustus-grid': {
    src: faustusGridExample,
    alt: '流放之路 1 浮士德市集 12×12 网格中文实机示例',
    aspectRatio: '440 / 489',
    maxWidth: '198px',
    doBox: { left: '2.30%', top: '11.43%', width: '95.40%', height: '85.86%' },
    dontBox: { left: '1.59%', top: '0.79%', width: '96.83%', height: '10.00%' },
    grid: { cols: 12, rows: 12 },
    caption: '中文实机示例 · 绿框紧贴浮士德市集 12×12 网格，避开顶部「商人/商店」页签'
  },
  'orb-health': {
    src: orbHealthExample,
    alt: '流放之路 1 左下生命球液面采样点中文实机示例',
    aspectRatio: '400 / 321',
    dontBox: { left: '30.17%', top: '28.97%', width: '17.24%', height: '15.02%' },
    point: { left: '39.66%', top: '59.01%' },
    caption: '中文实机示例 · 生命球偏中下纯红液面采样点（避开白光与装饰框）'
  },
  'orb-mana': {
    src: orbManaExample,
    alt: '流放之路 1 右下魔力球液面采样点中文实机示例',
    aspectRatio: '400 / 321',
    dontBox: { left: '56.03%', top: '28.97%', width: '17.24%', height: '15.02%' },
    point: { left: '65.52%', top: '60.09%' },
    caption: '中文实机示例 · 魔力球内侧纯蓝液面采样点（避开护盾反光与装饰框）'
  },
  'portal-center': {
    src: portalCenterExample,
    alt: '流放之路 1 角色上方蓝色传送门点击点中文实机示例',
    aspectRatio: '460 / 274',
    doBox: { left: '43.53%', top: '31.88%', width: '12.93%', height: '30.43%' },
    point: { left: '50.00%', top: '47.83%' },
    caption: '中文实机示例 · 瞄准角色上方蓝色传送门门洞中心（苍翠藏身处）'
  }
})

const props = defineProps({
  guideKey: { type: String, required: true },
  compact: { type: Boolean, default: false }
})

const meta = computed(() => resolveCalibrationGuideMeta(props.guideKey))
const realVisual = computed(() => (meta.value ? REAL_VISUALS[meta.value.diagram] || null : null))
const frameStyle = computed(() => {
  const rv = realVisual.value
  if (!rv?.maxWidth) return {}
  return { maxWidth: rv.maxWidth }
})
const doBoxStyle = computed(() => {
  const rv = realVisual.value
  if (!rv?.doBox) return {}
  if (!rv.grid) return rv.doBox
  return {
    ...rv.doBox,
    backgroundSize: `${100 / rv.grid.cols}% ${100 / rv.grid.rows}%`,
    backgroundImage: 'linear-gradient(to right, rgba(34, 197, 94, 0.78) 1px, transparent 1px), linear-gradient(to bottom, rgba(34, 197, 94, 0.78) 1px, transparent 1px)'
  }
})
</script>

<style scoped lang="less">
.calibration-visual-example {
  display: grid;
  grid-template-columns: 224px minmax(0, 1fr);
  align-items: center;
  gap: 14px;
  padding: 12px 14px;
  border: 1px solid var(--border-base);
  border-radius: var(--border-radius-md);
  background: var(--surface-2, var(--bg-secondary));

  &.is-compact {
    grid-template-columns: 184px minmax(0, 1fr);
    padding: 10px 12px;
    gap: 12px;
  }
}

.calibration-visual-example__figure {
  width: 100%;
  min-width: 0;
}

.calibration-svg {
  display: block;
  width: 100%;
  height: auto;
  border-radius: var(--border-radius-sm);
}

.calibration-real-title {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
}

.calibration-real-title__frame {
  position: relative;
  width: 100%;
  overflow: hidden;
  border-radius: var(--border-radius-sm);
  border: 1px solid var(--border-base);
  background: #0b0d10;

  img {
    display: block;
    width: 100%;
    height: auto;
  }
}

.calibration-real-title__do {
  position: absolute;
  box-sizing: border-box;
  border: 2px dashed #22c55e;
  border-radius: 3px;
  background-color: rgba(34, 197, 94, 0.14);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.65);

  &.has-grid {
    border-style: solid;
    background-color: rgba(34, 197, 94, 0.08);
  }
}

.calibration-real-title__dont {
  position: absolute;
  box-sizing: border-box;
  border: 1.5px dashed #ef4444;
  border-radius: 3px;
  background: rgba(239, 68, 68, 0.16);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
}

.calibration-real-title__point {
  position: absolute;
  width: 20px;
  height: 20px;
  transform: translate(-50%, -50%);
  border: 2px solid #22c55e;
  border-radius: 50%;
  background: rgba(34, 197, 94, 0.16);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.72);
  pointer-events: none;

  &::before,
  &::after {
    position: absolute;
    content: '';
    background: #22c55e;
    box-shadow: 0 0 2px rgba(0, 0, 0, 0.85);
  }

  &::before {
    left: 50%;
    top: -4px;
    width: 2px;
    height: 24px;
    transform: translateX(-50%);
  }

  &::after {
    top: 50%;
    left: -4px;
    width: 24px;
    height: 2px;
    transform: translateY(-50%);
  }
}

.calibration-visual-example.is-compact .calibration-real-title__point {
  width: 18px;
  height: 18px;

  &::before {
    top: -4px;
    height: 22px;
  }

  &::after {
    left: -4px;
    width: 22px;
  }
}

.calibration-real-title__point-dot {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 6px;
  height: 6px;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  background: #22c55e;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.8);
}

.calibration-real-title__caption {
  font-size: 10.5px;
  line-height: 1.35;
  color: var(--text-secondary);
  text-align: center;
}

.svg-panel {
  fill: var(--surface-1, var(--bg-primary));
  stroke: var(--border-base);
  stroke-width: 1.2;
}

.svg-slot-muted {
  fill: color-mix(in srgb, var(--text-secondary) 12%, var(--surface-1, var(--bg-primary)));
  stroke: var(--border-base);
  stroke-width: 1;
}

.svg-zone-do {
  fill: color-mix(in srgb, var(--success-color) 16%, transparent);
  stroke: var(--success-color);
  stroke-width: 2;
  stroke-dasharray: 5 3;
}

.svg-zone-dont {
  fill: color-mix(in srgb, var(--danger-color) 12%, transparent);
  stroke: var(--danger-color);
  stroke-width: 1.5;
  stroke-dasharray: 4 3;
}

.svg-grid-do {
  stroke: color-mix(in srgb, var(--success-color) 50%, transparent);
  stroke-width: 0.9;
}

.svg-grid-muted {
  stroke: var(--border-base);
  stroke-width: 0.9;
  stroke-dasharray: 3 3;
}

.svg-pill-do {
  fill: var(--surface-1, var(--bg-primary));
  stroke: var(--success-color);
  stroke-width: 1.2;
}

.svg-pill-text {
  fill: var(--success-color);
  font-size: 10px;
  font-weight: 600;
}

.svg-title-text {
  fill: var(--success-color);
  font-size: 11px;
  font-weight: 600;
}

.svg-label-dont {
  fill: var(--danger-color);
  font-size: 10px;
  font-weight: 600;
}

.svg-label-dont-sm {
  fill: var(--danger-color);
  font-size: 9px;
  font-weight: 600;
}

.calibration-visual-example__body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.calibration-visual-example__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.calibration-visual-example__why {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-regular);
}

.calibration-visual-example__legend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 10px;
  margin-top: 2px;
}

.legend-item {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 4px;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));

  &.is-do {
    color: var(--success-color);
    border-color: color-mix(in srgb, var(--success-color) 42%, var(--border-base));
  }

  &.is-dont {
    color: var(--danger-color);
    border-color: color-mix(in srgb, var(--danger-color) 42%, var(--border-base));
  }
}

@media (max-width: 680px) {
  .calibration-visual-example {
    grid-template-columns: 1fr;
  }
}
</style>
