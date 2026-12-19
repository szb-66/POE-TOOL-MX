<template>
  <div v-if="meta" class="calibration-visual-example" :class="{ 'is-compact': compact }">
    <div class="calibration-visual-example__figure" :aria-label="meta.title" role="img">
      <!-- 1. 统一实机参考图渲染位（支持任意已接入实图叠绿框/网格/红框禁区） -->
      <div v-if="realVisual" class="calibration-real-title">
        <div
          class="calibration-real-title__frame"
          :style="{ aspectRatio: realVisual.aspectRatio }"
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
        </div>
        <span class="calibration-real-title__caption">{{ realVisual.caption }}</span>
      </div>

      <!-- 2. 君锋镇异界冒险地图物品收获面板标题 / 永火接收舱标题（待补实机图） -->
      <svg v-else-if="meta.diagram === 'junfeng-reward-title' || meta.diagram === 'allflame-receiver-title'" viewBox="0 0 240 132" class="calibration-svg">
        <rect x="12" y="4" width="216" height="124" rx="6" class="svg-panel" />
        <rect x="44" y="10" width="152" height="26" rx="4" class="svg-zone-do" />
        <text x="120" y="27" text-anchor="middle" class="svg-title-text">
          {{ meta.diagram === 'junfeng-reward-title' ? '✓ 收获面板顶部固定标题' : '✓ 永火接收舱顶部标题' }}
        </text>
        <rect x="22" y="44" width="196" height="76" rx="4" class="svg-zone-dont" />
        <g class="svg-grid-muted">
          <line v-for="c in 7" :key="`jr-c-${c}`" :x1="28 + (184 * c) / 8" y1="50" :x2="28 + (184 * c) / 8" y2="114" />
          <line v-for="r in 3" :key="`jr-r-${r}`" x1="28" :y1="50 + (64 * r) / 4" x2="212" :y2="50 + (64 * r) / 4" />
        </g>
        <text x="120" y="88" text-anchor="middle" class="svg-label-dont">
          {{ meta.diagram === 'junfeng-reward-title' ? '✕ 勿框下方 12×11 物品格' : '✕ 勿框下方物品格与背景' }}
        </text>
      </svg>

      <!-- 3. 君锋镇 12×11 收获网格 / 6×10 碎片仓 / 3×3 海图（待补实机图） -->
      <svg v-else-if="meta.diagram === 'junfeng-grid' || meta.diagram === 'puzzle-inventory' || meta.diagram === 'puzzle-atlas'" viewBox="0 0 240 132" class="calibration-svg">
        <rect x="20" y="4" width="200" height="124" rx="6" class="svg-panel" />
        <rect x="28" y="10" width="184" height="18" rx="3" class="svg-zone-dont" />
        <text x="120" y="22" text-anchor="middle" class="svg-label-dont-sm">
          {{ meta.diagram === 'junfeng-grid' ? '✕ 收获面板顶部标题与按钮' : '✕ 顶部页签与外围装饰边框' }}
        </text>
        <rect x="28" y="34" width="184" height="84" rx="3" class="svg-zone-do" />
        <g class="svg-grid-do">
          <line v-for="c in (meta.diagram === 'puzzle-atlas' ? 2 : 5)" :key="`pg-c-${c}`" :x1="28 + (184 * c) / (meta.diagram === 'puzzle-atlas' ? 3 : 6)" y1="34" :x2="28 + (184 * c) / (meta.diagram === 'puzzle-atlas' ? 3 : 6)" y2="118" />
          <line v-for="r in (meta.diagram === 'puzzle-atlas' ? 2 : 4)" :key="`pg-r-${r}`" x1="28" :y1="34 + (84 * r) / (meta.diagram === 'puzzle-atlas' ? 3 : 5)" x2="212" :y2="34 + (84 * r) / (meta.diagram === 'puzzle-atlas' ? 3 : 5)" />
        </g>
        <rect x="52" y="66" width="136" height="20" rx="10" class="svg-pill-do" />
        <text x="120" y="79" text-anchor="middle" class="svg-pill-text">
          {{ meta.diagram === 'junfeng-grid' ? '✓ 12×11 收获网格外框' : meta.diagram === 'puzzle-inventory' ? '✓ 6×10 碎片仓外框' : '✓ 3×3 海图九格外框' }}
        </text>
      </svg>

      <!-- 4. 仓库根目录页签列表（待补实机图） -->
      <svg v-else-if="meta.diagram === 'stash-tab-list'" viewBox="0 0 240 132" class="calibration-svg">
        <rect x="10" y="4" width="220" height="124" rx="6" class="svg-panel" />
        <rect x="18" y="12" width="76" height="108" rx="3" class="svg-zone-do" />
        <rect x="24" y="20" width="64" height="14" rx="2" class="svg-slot-muted" />
        <rect x="24" y="40" width="64" height="14" rx="2" class="svg-slot-muted" />
        <rect x="24" y="60" width="64" height="14" rx="2" class="svg-slot-muted" />
        <rect x="24" y="80" width="64" height="14" rx="2" class="svg-slot-muted" />
        <text x="56" y="110" text-anchor="middle" class="svg-label-do">✓ 图标+名称</text>
        <rect x="98" y="12" width="16" height="108" rx="2" class="svg-zone-dont" />
        <rect x="120" y="12" width="102" height="108" rx="3" class="svg-zone-dont" />
        <text x="171" y="68" text-anchor="middle" class="svg-label-dont">✕ 滚动条与物品格</text>
      </svg>

      <!-- 5. 圣所地图/状态栏校准（待补实机图） -->
      <svg v-else-if="meta.diagram.startsWith('sanctum-')" viewBox="0 0 240 132" class="calibration-svg">
        <rect x="8" y="4" width="224" height="124" rx="6" class="svg-panel" />
        <rect v-if="meta.diagram === 'sanctum-map-group'" x="20" y="12" width="200" height="104" rx="4" class="svg-zone-do" />
        <rect v-else x="20" y="14" width="200" height="44" rx="4" class="svg-zone-do" />
        <rect v-if="meta.diagram !== 'sanctum-map-group'" x="20" y="66" width="200" height="50" rx="4" class="svg-zone-dont" />
        <text x="120" y="40" text-anchor="middle" class="svg-title-text">
          {{ meta.diagram === 'sanctum-map-group' ? '✓ 禁域地图标题/房间/路径' : meta.diagram === 'sanctum-embedded-hud' ? '✓ 地图内金币/坚毅启迪/图标' : '✓ 独立状态栏与禁域入口' }}
        </text>
        <text v-if="meta.diagram !== 'sanctum-map-group'" x="120" y="96" text-anchor="middle" class="svg-label-dont">✕ 勿框悬停浮层或错位布局</text>
      </svg>

      <!-- 4. 普通仓库页网格 -->
      <svg v-else-if="meta.diagram === 'stash-grid-root'" viewBox="0 0 240 132" class="calibration-svg">
        <rect x="24" y="4" width="192" height="124" rx="6" class="svg-panel" />
        <rect x="32" y="10" width="176" height="18" rx="3" class="svg-zone-dont" />
        <text x="120" y="22" text-anchor="middle" class="svg-label-dont-sm">✕ 顶部仓库标签栏</text>
        <rect x="32" y="34" width="176" height="74" rx="3" class="svg-zone-do" />
        <g class="svg-grid-do">
          <line v-for="c in 7" :key="`sr-c-${c}`" :x1="32 + (176 * c) / 8" y1="34" :x2="32 + (176 * c) / 8" y2="108" />
          <line v-for="r in 3" :key="`sr-r-${r}`" x1="32" :y1="34 + (74 * r) / 4" x2="208" :y2="34 + (74 * r) / 4" />
        </g>
        <rect x="66" y="61" width="108" height="20" rx="10" class="svg-pill-do" />
        <text x="120" y="74" text-anchor="middle" class="svg-pill-text">✓ 普通仓库格子区</text>
        <rect x="32" y="112" width="176" height="12" rx="2" class="svg-slot-muted" />
      </svg>

      <!-- 5. 文件夹内仓库页网格 -->
      <svg v-else-if="meta.diagram === 'stash-grid-folder'" viewBox="0 0 240 132" class="calibration-svg">
        <rect x="24" y="4" width="192" height="124" rx="6" class="svg-panel" />
        <rect x="32" y="10" width="176" height="32" rx="3" class="svg-zone-dont" />
        <line x1="36" y1="26" x2="204" y2="26" class="svg-grid-muted" />
        <text x="120" y="21" text-anchor="middle" class="svg-label-dont-sm">✕ 文件夹主标签</text>
        <text x="120" y="37" text-anchor="middle" class="svg-label-dont-sm">✕ 子页签栏（整体下移）</text>
        <rect x="32" y="47" width="176" height="64" rx="3" class="svg-zone-do" />
        <g class="svg-grid-do">
          <line v-for="c in 7" :key="`sf-c-${c}`" :x1="32 + (176 * c) / 8" y1="47" :x2="32 + (176 * c) / 8" y2="111" />
          <line v-for="r in 3" :key="`sf-r-${r}`" x1="32" :y1="47 + (64 * r) / 4" x2="208" :y2="47 + (64 * r) / 4" />
        </g>
        <rect x="62" y="69" width="116" height="20" rx="10" class="svg-pill-do" />
        <text x="120" y="82" text-anchor="middle" class="svg-pill-text">✓ 文件夹内格子区</text>
        <rect x="32" y="114" width="176" height="10" rx="2" class="svg-slot-muted" />
      </svg>

      <!-- 6. 生命球 / 魔力球检测点 -->
      <svg v-else-if="meta.diagram === 'orb-health' || meta.diagram === 'orb-mana'" viewBox="0 0 240 132" class="calibration-svg">
        <rect x="4" y="4" width="232" height="124" rx="6" class="svg-panel" />
        <!-- 外圈玻璃禁区 -->
        <circle cx="88" cy="68" r="52" class="svg-orb-rim" />
        <circle cx="88" cy="68" r="45" :class="meta.diagram === 'orb-health' ? 'svg-orb-life' : 'svg-orb-mana'" />
        <!-- 顶部反光禁区 -->
        <ellipse cx="75" cy="40" rx="18" ry="8" class="svg-orb-glare" />
        <line x1="42" y1="66" x2="134" y2="66" class="svg-level-line" />
        <!-- 正确采样十字点（约 58% 偏内侧） -->
        <circle cx="94" cy="66" r="10" class="svg-target-ring" />
        <circle cx="94" cy="66" r="3.5" class="svg-target-dot" />
        <line x1="94" y1="52" x2="94" y2="80" class="svg-target-cross" />
        <line x1="80" y1="66" x2="108" y2="66" class="svg-target-cross" />
        <!-- 标注 -->
        <text x="150" y="34" class="svg-label-dont-sm">✕ 避开玻璃框/白光</text>
        <text x="150" y="64" class="svg-label-do">✓ 约 58% 液面</text>
        <text x="150" y="80" class="svg-label-muted">低于此线颜色变暗</text>
        <text x="150" y="94" class="svg-label-muted">即自动触发喝药</text>
      </svg>

      <!-- 7. 角色中心传送门点击点 -->
      <svg v-else-if="meta.diagram === 'portal-center'" viewBox="0 0 240 132" class="calibration-svg">
        <rect x="4" y="4" width="232" height="124" rx="6" class="svg-panel" />
        <!-- 屏幕参考十字 -->
        <line x1="120" y1="12" x2="120" y2="102" class="svg-grid-muted" />
        <line x1="20" y1="62" x2="220" y2="62" class="svg-grid-muted" />
        <!-- 传送门椭圆 + 正确瞄准点 -->
        <ellipse cx="120" cy="54" rx="22" ry="30" class="svg-portal-oval" />
        <circle cx="120" cy="54" r="9" class="svg-target-ring" />
        <circle cx="120" cy="54" r="3" class="svg-target-dot" />
        <text x="150" y="48" class="svg-label-do">✓ 居中略偏上</text>
        <text x="150" y="62" class="svg-label-muted">传送门出现处</text>
        <!-- 底部技能栏禁区 -->
        <rect x="28" y="102" width="184" height="20" rx="3" class="svg-zone-dont" />
        <text x="120" y="116" text-anchor="middle" class="svg-label-dont-sm">✕ 底部血蓝球与技能栏</text>
      </svg>

      <!-- 8. 通货坐标 / 制作物品坐标 -->
      <svg v-else viewBox="0 0 240 132" class="calibration-svg">
        <rect x="4" y="4" width="232" height="124" rx="6" class="svg-panel" />
        <!-- 左侧通货小格 -->
        <g>
          <rect x="20" y="20" width="28" height="28" rx="3" class="svg-slot-muted" />
          <rect x="54" y="20" width="28" height="28" rx="3" :class="meta.diagram === 'currency-point' ? 'svg-zone-do' : 'svg-slot-muted'" />
          <rect x="20" y="54" width="28" height="28" rx="3" class="svg-slot-muted" />
          <rect x="54" y="54" width="28" height="28" rx="3" class="svg-slot-muted" />
          <circle v-if="meta.diagram === 'currency-point'" cx="68" cy="34" r="8" class="svg-target-ring" />
          <circle v-if="meta.diagram === 'currency-point'" cx="68" cy="34" r="3" class="svg-target-dot" />
        </g>
        <!-- 中央制作槽 -->
        <rect
          x="104"
          y="20"
          width="54"
          height="78"
          rx="4"
          :class="meta.diagram === 'item-position' ? 'svg-zone-do' : 'svg-slot-muted'"
        />
        <circle v-if="meta.diagram === 'item-position'" cx="131" cy="59" r="11" class="svg-target-ring" />
        <circle v-if="meta.diagram === 'item-position'" cx="131" cy="59" r="3.5" class="svg-target-dot" />
        <!-- 箭头与说明 -->
        <text x="131" y="114" text-anchor="middle" class="svg-label-muted">
          {{ meta.diagram === 'item-position' ? '待制作装备槽' : '通货页图标格' }}
        </text>
        <text x="170" y="48" class="svg-label-do">✓ 点图标</text>
        <text x="170" y="62" class="svg-label-do">正中心</text>
        <text x="170" y="84" class="svg-label-dont-sm">✕ 勿点边缘</text>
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
import inventoryGridExample from '@/assets/images/title-calibration/inventory-grid-example.webp'
import faustusGridExample from '@/assets/images/title-calibration/faustus-grid-example.webp'

const REAL_VISUALS = Object.freeze({
  'stash-title': {
    src: stashTitleExample,
    alt: '流放之路 1 仓库顶部标题真实界面示例',
    aspectRatio: '480 / 118',
    doBox: { left: '32.41%', top: '40.91%', width: '35.19%', height: '22.73%' },
    dontBox: { left: '2%', right: '2%', bottom: '2%', height: '24%' },
    caption: '国际服实图 · 绿框为标题牌（国服显示「仓库」）'
  },
  'inventory-title': {
    src: inventoryTitleExample,
    alt: '流放之路 1 背包顶部标题真实界面示例',
    aspectRatio: '480 / 118',
    doBox: { left: '32.41%', top: '40.91%', width: '35.19%', height: '22.73%' },
    dontBox: { left: '2%', right: '2%', bottom: '2%', height: '24%' },
    caption: '国际服实图 · 绿框为标题牌（国服显示「背包」）'
  },
  'inventory-grid': {
    src: inventoryGridExample,
    alt: '流放之路 1 背包 12×5 网格真实界面示例',
    aspectRatio: '440 / 373',
    doBox: { left: '1.82%', top: '47.86%', width: '95.45%', height: '46.88%' },
    dontBox: { left: '4%', top: '1.5%', width: '92%', height: '42%' },
    grid: { cols: 12, rows: 5 },
    caption: '国际服实图 · 绿框为原生 12×5 背包（国服请避开左侧扩展小包）'
  },
  'faustus-grid': {
    src: faustusGridExample,
    alt: '流放之路 1 浮士德市集 12×12 网格真实界面示例',
    aspectRatio: '360 / 393',
    doBox: { left: '2.42%', top: '8.75%', width: '95.76%', height: '87.78%' },
    dontBox: { left: '2%', top: '0.5%', width: '96%', height: '7.5%' },
    grid: { cols: 12, rows: 12 },
    caption: '国际服实图 · 绿框为浮士德市集 12×12 完整网格'
  }
})

const props = defineProps({
  guideKey: { type: String, required: true },
  compact: { type: Boolean, default: false }
})

const meta = computed(() => resolveCalibrationGuideMeta(props.guideKey))
const realVisual = computed(() => (meta.value ? REAL_VISUALS[meta.value.diagram] || null : null))
const doBoxStyle = computed(() => {
  const rv = realVisual.value
  if (!rv?.doBox) return {}
  if (!rv.grid) return rv.doBox
  return {
    ...rv.doBox,
    backgroundSize: `${100 / rv.grid.cols}% ${100 / rv.grid.rows}%`,
    backgroundImage: 'linear-gradient(to right, rgba(34, 197, 94, 0.72) 1px, transparent 1px), linear-gradient(to bottom, rgba(34, 197, 94, 0.72) 1px, transparent 1px)'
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
  gap: 5px;
}

.calibration-real-title__frame {
  position: relative;
  width: 100%;
  aspect-ratio: 480 / 118;
  overflow: hidden;
  border-radius: var(--border-radius-sm);
  border: 1px solid var(--border-base);
  background: #0b0d10;

  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
}

.calibration-real-title__do {
  position: absolute;
  box-sizing: border-box;
  border: 2px dashed var(--success-color);
  border-radius: 3px;
  background-color: color-mix(in srgb, var(--success-color) 14%, transparent);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55);

  &.has-grid {
    border-style: solid;
    background-color: color-mix(in srgb, var(--success-color) 8%, transparent);
  }
}

.calibration-real-title__dont {
  position: absolute;
  box-sizing: border-box;
  border: 1.5px dashed var(--danger-color);
  border-radius: 3px;
  background: color-mix(in srgb, var(--danger-color) 14%, transparent);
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

.svg-label-do {
  fill: var(--success-color);
  font-size: 10.5px;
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

.svg-label-muted {
  fill: var(--text-secondary);
  font-size: 9.5px;
}

.svg-orb-rim {
  fill: color-mix(in srgb, var(--danger-color) 10%, var(--surface-2, var(--bg-secondary)));
  stroke: var(--danger-color);
  stroke-width: 1.5;
  stroke-dasharray: 4 3;
}

.svg-orb-life {
  fill: color-mix(in srgb, var(--danger-color) 52%, var(--surface-1, var(--bg-primary)));
  stroke: var(--border-base);
  stroke-width: 1;
}

.svg-orb-mana {
  fill: color-mix(in srgb, var(--info-color, #709CC6) 58%, var(--surface-1, var(--bg-primary)));
  stroke: var(--border-base);
  stroke-width: 1;
}

.svg-orb-glare {
  fill: color-mix(in srgb, var(--text-primary) 26%, transparent);
  stroke: var(--danger-color);
  stroke-width: 1;
  stroke-dasharray: 2 2;
}

.svg-level-line {
  stroke: var(--success-color);
  stroke-width: 1.2;
  stroke-dasharray: 4 3;
}

.svg-portal-oval {
  fill: color-mix(in srgb, var(--info-color, #709CC6) 18%, transparent);
  stroke: var(--info-color, #709CC6);
  stroke-width: 1.5;
  stroke-dasharray: 4 2;
}

.svg-target-ring {
  fill: color-mix(in srgb, var(--success-color) 18%, transparent);
  stroke: var(--success-color);
  stroke-width: 1.8;
}

.svg-target-dot {
  fill: var(--success-color);
}

.svg-target-cross {
  stroke: var(--success-color);
  stroke-width: 1.4;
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
