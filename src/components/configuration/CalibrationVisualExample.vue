<template>
  <div v-if="meta" class="calibration-visual-example" :class="[`is-${resolvedVariant}`, { 'is-compact': compact }]">
    <!-- 模式 1：极简缩略图（供校准项右侧从属展示，点击放大高清标注大图） -->
    <button
      v-if="resolvedVariant === 'thumb'"
      type="button"
      class="calibration-thumb-trigger"
      :title="`点击查看高清标注示例：${meta.title}`"
      :aria-label="`查看高清标注示例：${meta.title}`"
      @click="openLightbox"
    >
      <span class="calibration-thumb-stage" :class="thumbSizeClass">
        <template v-if="realVisual">
          <img :src="realVisual.src" :alt="realVisual.alt" />
          <span
            v-if="realVisual.dontBox"
            class="calibration-overlay calibration-overlay--dont is-mini"
            :style="realVisual.dontBox"
            aria-hidden="true"
          />
          <span
            v-if="realVisual.doBox"
            class="calibration-overlay calibration-overlay--do is-mini"
            :class="{ 'has-grid': Boolean(realVisual.grid) }"
            :style="doBoxStyle"
            aria-hidden="true"
          />
          <span
            v-if="realVisual.point"
            class="calibration-overlay calibration-overlay--point is-mini"
            :style="realVisual.point"
            aria-hidden="true"
          >
            <i class="calibration-overlay__point-dot" />
          </span>
        </template>
        <svg v-else :viewBox="'0 0 240 132'" class="calibration-svg is-thumb" aria-hidden="true">
          <rect x="12" y="6" width="216" height="120" rx="6" class="svg-panel" />
          <rect x="26" y="18" width="188" height="44" rx="4" class="svg-zone-do" />
          <rect x="26" y="70" width="188" height="44" rx="4" class="svg-zone-dont" />
        </svg>
        <span class="calibration-zoom-chip" aria-hidden="true">
          <el-icon><ZoomIn /></el-icon>
        </span>
      </span>
      <span class="calibration-thumb-label">示例</span>
    </button>

    <!-- 模式 2：紧凑辅助参考条（低高度单行从属参考，点击缩略图或按钮查看高清标注大图） -->
    <div v-else class="calibration-strip">
      <button
        type="button"
        class="calibration-strip__thumb"
        :title="`点击查看高清标注示例：${meta.title}`"
        :aria-label="`查看高清标注示例：${meta.title}`"
        @click="openLightbox"
      >
        <span class="calibration-thumb-stage" :class="thumbSizeClass">
          <template v-if="realVisual">
            <img :src="realVisual.src" :alt="realVisual.alt" />
            <span
              v-if="realVisual.dontBox"
              class="calibration-overlay calibration-overlay--dont is-mini"
              :style="realVisual.dontBox"
              aria-hidden="true"
            />
            <span
              v-if="realVisual.doBox"
              class="calibration-overlay calibration-overlay--do is-mini"
              :class="{ 'has-grid': Boolean(realVisual.grid) }"
              :style="doBoxStyle"
              aria-hidden="true"
            />
            <span
              v-if="realVisual.point"
              class="calibration-overlay calibration-overlay--point is-mini"
              :style="realVisual.point"
              aria-hidden="true"
            >
              <i class="calibration-overlay__point-dot" />
            </span>
          </template>
          <svg v-else viewBox="0 0 240 132" class="calibration-svg is-thumb" aria-hidden="true">
            <rect x="12" y="6" width="216" height="120" rx="6" class="svg-panel" />
            <rect x="26" y="18" width="188" height="44" rx="4" class="svg-zone-do" />
            <rect x="26" y="70" width="188" height="44" rx="4" class="svg-zone-dont" />
          </svg>
          <span class="calibration-zoom-chip" aria-hidden="true">
            <el-icon><ZoomIn /></el-icon>
          </span>
        </span>
      </button>

      <div class="calibration-strip__body">
        <div class="calibration-strip__title">
          <span class="calibration-strip__eyebrow">示例</span>
          <strong>{{ meta.title }}</strong>
        </div>
        <p class="calibration-strip__hint">{{ meta.doLabel }} · {{ meta.dontLabel }}</p>
      </div>

      <el-button
        class="calibration-strip__zoom-btn"
        size="small"
        text
        type="primary"
        @click="openLightbox"
      >
        <el-icon><ZoomIn /></el-icon>
        <span>查看大图</span>
      </el-button>
    </div>

    <!-- 高清标注大图灯箱（append-to-body，完整保留等比对齐绿框/网格线/准星/红框禁区） -->
    <el-dialog
      v-model="lightboxOpen"
      append-to-body
      align-center
      destroy-on-close
      :title="meta.title"
      width="min(760px, 92vw)"
      class="calibration-lightbox-dialog"
      :close-on-click-modal="true"
      :close-on-press-escape="true"
      :show-close="true"
    >
      <div class="calibration-lightbox">
        <div class="calibration-lightbox__canvas">
          <!-- 1. 高清实机底图 + 像素级等比标注叠加层 -->
          <div v-if="realVisual" class="calibration-lightbox__stage">
            <img
              :src="realVisual.src"
              :alt="realVisual.alt"
              class="calibration-lightbox__img"
              :class="{ 'is-wide': Boolean(realVisual.wide) }"
            />
            <span
              v-if="realVisual.dontBox"
              class="calibration-overlay calibration-overlay--dont is-large"
              :style="realVisual.dontBox"
              :title="meta.dontLabel"
            />
            <span
              v-if="realVisual.doBox"
              class="calibration-overlay calibration-overlay--do is-large"
              :class="{ 'has-grid': Boolean(realVisual.grid) }"
              :style="doBoxStyle"
              :title="meta.doLabel"
            />
            <span
              v-if="realVisual.point"
              class="calibration-overlay calibration-overlay--point is-large"
              :style="realVisual.point"
              :title="meta.doLabel"
              aria-hidden="true"
            >
              <i class="calibration-overlay__point-dot" />
            </span>
          </div>

          <!-- 2. 过期赛季：永火接收舱标题（矢量示意） -->
          <svg v-else-if="meta.diagram === 'allflame-receiver-title'" viewBox="0 0 240 132" class="calibration-svg is-large">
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
          <svg v-else-if="meta.diagram === 'puzzle-inventory' || meta.diagram === 'puzzle-atlas'" viewBox="0 0 240 132" class="calibration-svg is-large">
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
          <svg v-else viewBox="0 0 240 132" class="calibration-svg is-large">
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

        <div class="calibration-lightbox__details">
          <p v-if="realVisual?.caption" class="calibration-lightbox__caption">{{ realVisual.caption }}</p>
          <p class="calibration-lightbox__why">{{ meta.why }}</p>
          <div class="calibration-lightbox__legend">
            <span class="legend-item is-do">{{ meta.doLabel }}</span>
            <span class="legend-item is-dont">{{ meta.dontLabel }}</span>
          </div>
        </div>
      </div>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { ZoomIn } from '@element-plus/icons-vue'
import { resolveCalibrationGuideMeta } from './calibrationGuideMeta.js'
import stashTitleExample from '@/assets/images/title-calibration/stash-title-example.webp'
import inventoryTitleExample from '@/assets/images/title-calibration/inventory-title-example.webp'
import stashGridRootExample from '@/assets/images/title-calibration/stash-grid-root-example.webp'
import stashGridFolderExample from '@/assets/images/title-calibration/stash-grid-folder-example.webp'
import inventoryGridExample from '@/assets/images/title-calibration/inventory-grid-example.webp'
import stashTabListExample from '@/assets/images/title-calibration/stash-tab-list-example.webp'
import itemPositionExample from '@/assets/images/title-calibration/item-position-example.webp'
import currencyPointExample from '@/assets/images/title-calibration/currency-point-example.webp'
import essenceItemPositionExample from '@/assets/images/title-calibration/essence-item-position-example.webp'
import essencePositionExample from '@/assets/images/title-calibration/essence-position-example.webp'
import junfengRewardTitleExample from '@/assets/images/title-calibration/junfeng-reward-title-example.webp'
import junfengGridExample from '@/assets/images/title-calibration/junfeng-grid-example.webp'
import faustusGridExample from '@/assets/images/title-calibration/faustus-grid-example.webp'
import faustusMerchantTitleExample from '@/assets/images/title-calibration/faustus-merchant-title-example.webp'
import bestiaryBookmarkTitleExample from '@/assets/images/title-calibration/bestiary-bookmark-title-example.webp'
import bestiaryClickPointExample from '@/assets/images/title-calibration/bestiary-click-point-example.webp'
import orbHealthExample from '@/assets/images/title-calibration/orb-health-example.webp'
import orbManaExample from '@/assets/images/title-calibration/orb-mana-example.webp'
import flaskBarExample from '@/assets/images/title-calibration/flask-bar-example.webp'
import portalCenterExample from '@/assets/images/title-calibration/portal-center-example.webp'
import harvestWorkbenchExample from '@/assets/images/title-calibration/harvest-workbench-example.webp'

const REAL_VISUALS = Object.freeze({
  'stash-title': {
    src: stashTitleExample,
    alt: '流放之路 1 仓库顶部「仓库」标题中文实机示例',
    shape: 'wide',
    wide: true,
    doBox: { left: '32.21%', top: '40.24%', width: '35.39%', height: '23.58%' },
    dontBox: { left: '1.19%', top: '73.98%', width: '97.61%', height: '23.58%' },
    caption: '中文实机示例 · 绿框为顶部「仓库」标题牌（国际服英文为 STASH）'
  },
  'inventory-title': {
    src: inventoryTitleExample,
    alt: '流放之路 1 背包顶部「道具」标题中文实机示例',
    shape: 'wide',
    wide: true,
    doBox: { left: '32.41%', top: '40.24%', width: '35.39%', height: '23.58%' },
    dontBox: { left: '1.19%', top: '72.36%', width: '97.61%', height: '25.20%' },
    caption: '中文实机示例 · 绿框为顶部「道具」标题牌（国际服英文为 INVENTORY）'
  },
  'stash-grid-root': {
    src: stashGridRootExample,
    alt: '流放之路 1 文件夹外普通仓库页 12×12 网格中文实机示例',
    shape: 'square',
    doBox: { left: '2.39%', top: '7.41%', width: '94.81%', height: '88.70%' },
    dontBox: { left: '1.22%', top: '2.00%', width: '97.25%', height: '4.58%' },
    grid: { cols: 12, rows: 12 },
    caption: '中文实机示例 · 绿框紧贴普通仓库 12×12 格子外框（24×24 共用外框）'
  },
  'stash-grid-folder': {
    src: stashGridFolderExample,
    alt: '流放之路 1 文件夹内仓库页 12×12 网格中文实机示例',
    shape: 'square',
    doBox: { left: '2.29%', top: '11.64%', width: '95.43%', height: '85.75%' },
    dontBox: { left: '1.22%', top: '1.64%', width: '97.56%', height: '9.32%' },
    grid: { cols: 12, rows: 12 },
    caption: '中文实机示例 · 绿框为两排页签下方的文件夹内仓库 12×12 网格'
  },
  'inventory-grid': {
    src: inventoryGridExample,
    alt: '流放之路 1 原生 12×5 背包网格中文实机示例',
    shape: 'square',
    doBox: { left: '2.40%', top: '49.35%', width: '95.28%', height: '46.36%' },
    dontBox: { left: '4.00%', top: '1.87%', width: '92.40%', height: '45.50%' },
    grid: { cols: 12, rows: 5 },
    caption: '中文实机示例 · 绿框仅框右侧原生 12×5 背包（勿框装备栏与国服小包）'
  },
  'stash-tab-list': {
    src: stashTabListExample,
    alt: '流放之路 1 仓库根目录页签列表区域中文实机示例',
    shape: 'tall',
    doBox: { left: '25.33%', top: '3.53%', width: '56.00%', height: '93.80%' },
    dontBox: { left: '8.67%', top: '1.60%', width: '15.33%', height: '95.35%' },
    caption: '中文实机示例 · 绿框仅框列表「图标 + 名称」内容区，避开边栏与滚动条'
  },
  'item-position': {
    src: itemPositionExample,
    alt: '流放之路 1 通货仓中央待制作装备槽中文实机示例',
    shape: 'landscape',
    wide: true,
    doBox: { left: '40.24%', top: '14.55%', width: '19.29%', height: '73.64%' },
    point: { left: '49.88%', top: '51.36%' },
    caption: '中文实机示例 · 瞄准通货仓中央待制作装备槽正中心'
  },
  'currency-point': {
    src: currencyPointExample,
    alt: '流放之路 1 通货仓库图标正中心取点中文实机示例',
    shape: 'wide',
    wide: true,
    doBox: { left: '13.00%', top: '14.62%', width: '9.00%', height: '34.62%' },
    point: { left: '17.50%', top: '31.92%' },
    caption: '中文实机示例 · 点在目标通货图标正中心（以改造石为例，避开数字角）'
  },
  'essence-item-position': {
    src: essenceItemPositionExample,
    alt: '流放之路 1 精华仓库页底部中央待制作装备槽实机示例',
    shape: 'landscape',
    wide: true,
    doBox: { left: '40.19%', top: '18.33%', width: '19.61%', height: '72.17%' },
    point: { left: '50.00%', top: '54.41%' },
    caption: '中文实机示例 · 瞄准精华仓库页底部中央待制作装备槽正中心'
  },
  'essence-position': {
    src: essencePositionExample,
    alt: '流放之路 1 精华仓库页目标精华图标正中心取点实机示例',
    shape: 'landscape',
    wide: true,
    doBox: { left: '19.79%', top: '38.14%', width: '14.49%', height: '28.18%' },
    point: { left: '27.03%', top: '52.23%' },
    caption: '中文实机示例 · 点在目标精华图标正中心（避开左上角堆叠数字与相邻精华格）'
  },
  'junfeng-reward-title': {
    src: junfengRewardTitleExample,
    alt: '流放之路 1 君锋镇异界冒险地图物品收获面板顶部「奖励」标题中文实机示例',
    shape: 'wide',
    wide: true,
    doBox: { left: '33.18%', top: '16.13%', width: '33.64%', height: '27.42%' },
    dontBox: { left: '1.87%', top: '66.94%', width: '96.26%', height: '30.65%' },
    caption: '中文实机示例 · 绿框为异界冒险收获面板顶部「奖励」标题牌'
  },
  'junfeng-grid': {
    src: junfengGridExample,
    alt: '流放之路 1 君锋镇异界冒险地图物品收获面板 12×11 网格中文实机示例',
    shape: 'square',
    doBox: { left: '4.02%', top: '15.45%', width: '91.97%', height: '81.49%' },
    dontBox: { left: '1.93%', top: '1.04%', width: '96.14%', height: '13.73%' },
    grid: { cols: 12, rows: 11 },
    caption: '中文实机示例 · 绿框紧贴收获面板下方 12×11 网格（勿框顶部「奖励」与 -1-）'
  },
  'faustus-grid': {
    src: faustusGridExample,
    alt: '流放之路 1 浮士德市集 12×12 网格中文实机示例',
    shape: 'square',
    doBox: { left: '2.30%', top: '11.43%', width: '95.40%', height: '85.86%' },
    dontBox: { left: '1.59%', top: '0.79%', width: '96.83%', height: '10.00%' },
    grid: { cols: 12, rows: 12 },
    caption: '中文实机示例 · 绿框紧贴浮士德市集 12×12 网格，避开顶部「商人/商店」页签'
  },
  'faustus-merchant-title': {
    src: faustusMerchantTitleExample,
    alt: '流放之路 1 浮士德商人面板顶部「商人」标题中文实机示例',
    shape: 'wide',
    wide: true,
    doBox: { left: '32.70%', top: '29.38%', width: '34.91%', height: '21.25%' },
    dontBox: { left: '2.20%', top: '78.75%', width: '95.60%', height: '19.38%' },
    caption: '中文实机示例 · 绿框为顶部「商人」标题牌（国际服英文为 MERCHANT，也可框选下方「商店 / 收益」固定栏）'
  },
  'bestiary-bookmark-title': {
    src: bestiaryBookmarkTitleExample,
    alt: '流放之路 1 猎魔笔记右侧底部亮起的橙色兽骨书签中文实机示例',
    shape: 'square',
    doBox: { left: '56.67%', top: '46.14%', width: '29.44%', height: '44.77%' },
    dontBox: { left: '56.67%', top: '13.64%', width: '29.44%', height: '31.36%' },
    caption: '中文实机示例 · 绿框紧贴猎魔笔记右侧底部亮起的橙色兽骨书签图标（勿框上方其他页签）'
  },
  'bestiary-click-point': {
    src: bestiaryClickPointExample,
    alt: '流放之路 1 猎魔笔记左上角首张魔物卡片正中心执行坐标中文实机示例',
    shape: 'landscape',
    wide: true,
    doBox: { left: '6.79%', top: '33.59%', width: '23.57%', height: '38.46%' },
    point: { left: '18.57%', top: '52.82%' },
    caption: '中文实机示例 · 绿框与准星标出猎魔笔记左上角第一张魔物卡片正中心'
  },
  'orb-health': {
    src: orbHealthExample,
    alt: '流放之路 1 左下生命球液面采样点中文实机示例',
    shape: 'landscape',
    dontBox: { left: '30.17%', top: '28.97%', width: '17.24%', height: '15.02%' },
    point: { left: '39.66%', top: '59.01%' },
    caption: '中文实机示例 · 生命球偏中下纯红液面采样点（避开白光与装饰框）'
  },
  'orb-mana': {
    src: orbManaExample,
    alt: '流放之路 1 右下魔力球液面采样点中文实机示例',
    shape: 'landscape',
    dontBox: { left: '56.03%', top: '28.97%', width: '17.24%', height: '15.02%' },
    point: { left: '65.52%', top: '60.09%' },
    caption: '中文实机示例 · 魔力球内侧纯蓝液面采样点（避开护盾反光与装饰框）'
  },
  'flask-bar': {
    src: flaskBarExample,
    alt: '流放之路 1 底部 5 槽药剂栏与黄色进度条实机示例',
    shape: 'wide',
    wide: true,
    doBox: { left: '22.76%', top: '28.68%', width: '68.78%', height: '68.38%' },
    dontBox: { left: '0.81%', top: '12.87%', width: '18.21%', height: '83.46%' },
    caption: '实机示例 · 绿框为 1~5 号药剂栏范围（亦可直接框选底部 5 槽黄色进度条带），勿框左侧按钮列'
  },
  'portal-center': {
    src: portalCenterExample,
    alt: '流放之路 1 角色上方蓝色传送门点击点中文实机示例',
    shape: 'landscape',
    wide: true,
    doBox: { left: '43.53%', top: '31.88%', width: '12.93%', height: '30.43%' },
    point: { left: '50.00%', top: '47.83%' },
    caption: '中文实机示例 · 瞄准角色上方蓝色传送门门洞中心（苍翠藏身处）'
  },
  'harvest-item-position': {
    src: harvestWorkbenchExample,
    alt: '流放之路 1 花园工艺台中间待制作装备槽正中心中文实机示例',
    shape: 'wide',
    wide: true,
    doBox: { left: '69.59%', top: '36.49%', width: '11.47%', height: '37.54%' },
    point: { left: '75.32%', top: '55.26%' },
    caption: '中文实机示例 · 瞄准花园工艺台中间装备槽内待制作物品正中心'
  },
  'harvest-craft-button': {
    src: harvestWorkbenchExample,
    alt: '流放之路 1 花园工艺台「工艺(非绑定)」按钮正中心中文实机示例',
    shape: 'wide',
    wide: true,
    doBox: { left: '68.18%', top: '78.60%', width: '14.29%', height: '7.19%' },
    point: { left: '75.32%', top: '82.19%' },
    caption: '中文实机示例 · 瞄准中间装备槽下方「工艺(非绑定)」按钮正中心'
  }
})

const props = defineProps({
  guideKey: { type: String, required: true },
  compact: { type: Boolean, default: false },
  variant: { type: String, default: 'strip' }
})

const lightboxOpen = ref(false)
const meta = computed(() => resolveCalibrationGuideMeta(props.guideKey))
const realVisual = computed(() => (meta.value ? REAL_VISUALS[meta.value.diagram] || null : null))
const resolvedVariant = computed(() => (props.variant === 'thumb' ? 'thumb' : 'strip'))
const thumbSizeClass = computed(() => {
  const shape = realVisual.value?.shape || 'landscape'
  return `is-shape-${shape}`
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

function openLightbox() {
  lightboxOpen.value = true
}
</script>

<style scoped lang="less">
.calibration-visual-example {
  min-width: 0;
}

.calibration-visual-example.is-thumb {
  flex: 0 0 auto;
}

.calibration-thumb-trigger {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: color 0.16s ease, transform 0.16s ease;

  &:hover,
  &:focus-visible {
    color: var(--brand-color, var(--primary-color));
    outline: none;

    .calibration-thumb-stage {
      border-color: var(--brand-color, var(--primary-color));
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.22);
    }

    .calibration-zoom-chip {
      opacity: 1;
      transform: scale(1);
    }
  }
}

.calibration-thumb-label {
  font-size: 11px;
  line-height: 1.2;
  white-space: nowrap;
}

.calibration-strip {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border-radius: var(--border-radius-md, 8px);
  background: color-mix(in srgb, var(--surface-2, var(--bg-secondary)) 72%, transparent);
}

.calibration-strip__thumb {
  flex: 0 0 auto;
  display: inline-flex;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;

  &:hover,
  &:focus-visible {
    outline: none;

    .calibration-thumb-stage {
      border-color: var(--brand-color, var(--primary-color));
    }

    .calibration-zoom-chip {
      opacity: 1;
      transform: scale(1);
    }
  }
}

.calibration-strip__body {
  flex: 1 1 auto;
  min-width: 0;
  display: grid;
  gap: 2px;
}

.calibration-strip__title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
  color: var(--text-primary);

  strong {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.calibration-strip__eyebrow {
  flex: 0 0 auto;
  font-size: 10.5px;
  line-height: 1.3;
  padding: 1px 5px;
  border-radius: 4px;
  color: var(--text-secondary);
  background: color-mix(in srgb, var(--text-secondary) 12%, transparent);
}

.calibration-strip__hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.calibration-strip__zoom-btn {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding-inline: 6px;
}

.calibration-thumb-stage {
  position: relative;
  display: inline-block;
  overflow: hidden;
  border-radius: 6px;
  border: 1px solid var(--border-base);
  background: #0b0d10;
  transition: border-color 0.16s ease, box-shadow 0.16s ease;

  img {
    display: block;
    width: 100%;
    height: auto;
  }

  &.is-shape-square {
    width: 74px;
  }

  &.is-shape-landscape {
    width: 92px;
  }

  &.is-shape-wide {
    width: 112px;
  }

  &.is-shape-tall {
    width: 44px;
  }
}

.calibration-zoom-chip {
  position: absolute;
  right: 4px;
  bottom: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  background: rgba(11, 13, 16, 0.78);
  color: #f8fafc;
  font-size: 12px;
  opacity: 0.86;
  transform: scale(0.95);
  transition: opacity 0.16s ease, transform 0.16s ease;
  pointer-events: none;
}

.calibration-overlay {
  position: absolute;
  box-sizing: border-box;
  pointer-events: none;
}

.calibration-overlay--do {
  border: 2px dashed #22c55e;
  border-radius: 3px;
  background-color: rgba(34, 197, 94, 0.14);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.65);

  &.is-mini {
    border-width: 1.5px;
  }

  &.has-grid {
    border-style: solid;
    background-color: rgba(34, 197, 94, 0.08);
  }
}

.calibration-overlay--dont {
  border: 1.5px dashed #ef4444;
  border-radius: 3px;
  background: rgba(239, 68, 68, 0.16);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);

  &.is-mini {
    border-width: 1px;
  }
}

.calibration-overlay--point {
  width: 24px;
  height: 24px;
  transform: translate(-50%, -50%);
  border: 2px solid #22c55e;
  border-radius: 50%;
  background: rgba(34, 197, 94, 0.16);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.72);

  &::before,
  &::after {
    position: absolute;
    content: '';
    background: #22c55e;
    box-shadow: 0 0 2px rgba(0, 0, 0, 0.85);
  }

  &::before {
    left: 50%;
    top: -5px;
    width: 2px;
    height: 30px;
    transform: translateX(-50%);
  }

  &::after {
    top: 50%;
    left: -5px;
    width: 30px;
    height: 2px;
    transform: translateY(-50%);
  }

  &.is-mini {
    width: 14px;
    height: 14px;
    border-width: 1.5px;

    &::before {
      top: -3px;
      width: 1.5px;
      height: 17px;
    }

    &::after {
      left: -3px;
      width: 17px;
      height: 1.5px;
    }
  }
}

.calibration-overlay__point-dot {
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

.calibration-overlay--point.is-mini .calibration-overlay__point-dot {
  width: 4px;
  height: 4px;
}

.calibration-lightbox {
  display: grid;
  gap: 14px;
}

.calibration-lightbox__canvas {
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 14px;
  border-radius: 10px;
  background: #0b0d10;
  border: 1px solid var(--border-base);
}

.calibration-lightbox__stage {
  position: relative;
  display: inline-block;
  max-width: 100%;
  line-height: 0;
  overflow: hidden;
  border-radius: 6px;
}

.calibration-lightbox__img {
  display: block;
  width: auto;
  height: auto;
  max-width: min(680px, 82vw);
  max-height: 58vh;

  &.is-wide {
    width: min(600px, 82vw);
    height: auto;
  }
}

.calibration-lightbox__details {
  display: grid;
  gap: 8px;
}

.calibration-lightbox__caption {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.calibration-lightbox__why {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-primary);
}

.calibration-lightbox__legend {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 10px;
}

.legend-item {
  font-size: 12px;
  padding: 3px 9px;
  border-radius: 5px;
  border: 1px solid var(--border-base);
  background: var(--surface-1, var(--bg-primary));

  &.is-do {
    color: var(--success-color);
    border-color: color-mix(in srgb, var(--success-color) 48%, var(--border-base));
  }

  &.is-dont {
    color: var(--danger-color);
    border-color: color-mix(in srgb, var(--danger-color) 48%, var(--border-base));
  }
}

.calibration-svg {
  display: block;
  width: 100%;
  height: auto;
  border-radius: var(--border-radius-sm, 6px);

  &.is-large {
    width: min(520px, 82vw);
  }
}

.svg-panel {
  fill: var(--surface-1, var(--bg-primary));
  stroke: var(--border-base);
  stroke-width: 1.2;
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

@media (max-width: 600px) {
  .calibration-strip {
    flex-wrap: wrap;
  }

  .calibration-strip__hint {
    white-space: normal;
  }
}
</style>
