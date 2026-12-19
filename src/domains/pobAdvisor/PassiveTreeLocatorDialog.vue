<template>
  <el-dialog
    :model-value="visible"
    width="min(860px, 94vw)"
    top="5vh"
    class="passive-locator-dialog"
    :title="dialogTitle"
    destroy-on-close
    append-to-body
    @update:model-value="val => $emit('update:visible', val)"
  >
    <div v-if="!hasMapData" class="locator-empty">
      当前报告未包含天赋树坐标数据，请点击顶部「重新分析」生成最新天赋树定位信息。
    </div>

    <div v-else class="locator-shell">
      <!-- 顶部工具栏与图例 -->
      <div class="locator-toolbar">
        <div class="locator-legend">
          <span v-if="removeNodes.length" class="legend-item">
            <i class="dot dot-remove" />
            退掉 ({{ removeNodes.length }})
          </span>
          <span v-if="addNodes.length" class="legend-item">
            <i class="dot dot-add" />
            新点 ({{ addNodes.length }})
          </span>
          <span class="legend-item">
            <i class="dot dot-alloc" />
            已点骨架
          </span>
          <span class="legend-item">
            <i class="dot dot-unalloc" />
            周边天赋圈
          </span>
        </div>

        <div class="locator-controls">
          <el-button-group size="small">
            <el-button
              v-if="removeNodes.length"
              :type="activePreset === 'remove' ? 'danger' : 'default'"
              @click="focusTarget('remove')"
            >
              聚焦退点
            </el-button>
            <el-button
              v-if="addNodes.length"
              :type="activePreset === 'add' ? 'success' : 'default'"
              @click="focusTarget('add')"
            >
              聚焦加点
            </el-button>
            <el-button
              v-if="removeNodes.length && addNodes.length"
              :type="activePreset === 'both' ? 'primary' : 'default'"
              @click="focusTarget('both')"
            >
              同屏查看
            </el-button>
            <el-button
              :type="activePreset === 'full' ? 'primary' : 'default'"
              @click="focusTarget('full')"
            >
              全景
            </el-button>
          </el-button-group>

          <el-button-group size="small">
            <el-button @click="zoomBy(0.75)">+</el-button>
            <el-button @click="zoomBy(1.33)">-</el-button>
          </el-button-group>
        </div>
      </div>

      <!-- SVG 交互式天赋树画布 -->
      <div
        ref="canvasRef"
        class="locator-canvas"
        :class="{ dragging }"
        @wheel.prevent="onWheel"
        @mousedown="onMouseDown"
        @mousemove="onMouseMove"
        @mouseup="onMouseUp"
        @mouseleave="onMouseLeave"
      >
        <svg
          :viewBox="`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`"
          class="tree-svg"
          preserveAspectRatio="xMidYMid meet"
        >
          <defs>
            <radialGradient id="poeTreeBg" cx="50%" cy="50%" r="60%">
              <stop offset="0%" stop-color="#18202c" />
              <stop offset="100%" stop-color="#0b0f16" />
            </radialGradient>
            <filter id="glowRed" x="-60%" y="-60%" width="220%" height="220%">
              <feGaussianBlur :stdDeviation="u(3.2)" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id="glowGreen" x="-60%" y="-60%" width="220%" height="220%">
              <feGaussianBlur :stdDeviation="u(3.2)" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <!-- 背景底板 -->
          <rect
            :x="viewBox.x - viewBox.w"
            :y="viewBox.y - viewBox.h"
            :width="viewBox.w * 3"
            :height="viewBox.h * 3"
            fill="url(#poeTreeBg)"
          />

          <!-- 中心极坐标方位参考环 -->
          <g class="guide-grid" opacity="0.22">
            <circle cx="0" cy="0" :r="guideRadius * 0.38" fill="none" stroke="#64748b" :stroke-width="u(1)" :stroke-dasharray="`${u(6)} ${u(6)}`" />
            <circle cx="0" cy="0" :r="guideRadius * 0.72" fill="none" stroke="#64748b" :stroke-width="u(1)" :stroke-dasharray="`${u(6)} ${u(6)}`" />
            <circle cx="0" cy="0" :r="guideRadius" fill="none" stroke="#64748b" :stroke-width="u(1)" :stroke-dasharray="`${u(8)} ${u(8)}`" />
            <line :x1="-guideRadius * 1.05" y1="0" :x2="guideRadius * 1.05" y2="0" stroke="#475569" :stroke-width="u(0.8)" />
            <line x1="0" :y1="-guideRadius * 1.05" x2="0" :y2="guideRadius * 1.05" stroke="#475569" :stroke-width="u(0.8)" />
          </g>

          <!-- 连线层：先画未点，再画已点，最后画高亮目标连线 -->
          <g class="edges-layer">
            <line
              v-for="edge in unallocEdges"
              :key="`eu-${edge.a}-${edge.b}`"
              :x1="edge.x1"
              :y1="edge.y1"
              :x2="edge.x2"
              :y2="edge.y2"
              stroke="rgba(148, 163, 184, 0.28)"
              :stroke-width="u(1.2)"
            />
            <line
              v-for="edge in allocEdges"
              :key="`ea-${edge.a}-${edge.b}`"
              :x1="edge.x1"
              :y1="edge.y1"
              :x2="edge.x2"
              :y2="edge.y2"
              stroke="rgba(229, 184, 105, 0.78)"
              :stroke-width="u(2.2)"
              stroke-linecap="round"
            />
            <line
              v-for="edge in targetEdges"
              :key="`et-${edge.a}-${edge.b}`"
              :x1="edge.x1"
              :y1="edge.y1"
              :x2="edge.x2"
              :y2="edge.y2"
              :stroke="edge.kind === 'remove' ? '#f87171' : '#4ade80'"
              :stroke-width="u(2.6)"
              :stroke-dasharray="`${u(5)} ${u(4)}`"
              stroke-linecap="round"
            />
          </g>

          <!-- 节点层：未点背景节点 -->
          <g class="nodes-bg">
            <g
              v-for="node in bgNodes"
              :key="`nb-${node.id}`"
              class="node-hit"
              @mouseenter="hoveredNode = node"
              @mouseleave="hoveredNode = null"
            >
              <polygon
                v-if="node.type === 'Keystone'"
                :points="diamondPoints(node.x, node.y, u(6.2))"
                fill="#1e293b"
                stroke="#64748b"
                :stroke-width="u(1.3)"
              />
              <rect
                v-else-if="node.type === 'Socket'"
                :x="node.x - u(4.2)"
                :y="node.y - u(4.2)"
                :width="u(8.4)"
                :height="u(8.4)"
                rx="1"
                fill="#1e293b"
                stroke="#64748b"
                :stroke-width="u(1.2)"
              />
              <circle
                v-else
                :cx="node.x"
                :cy="node.y"
                :r="nodeRadius(node)"
                :fill="node.type === 'Mastery' ? '#312e81' : '#1e293b'"
                :stroke="node.type === 'Notable' ? '#94a3b8' : '#475569'"
                :stroke-width="u(1.1)"
              />
            </g>
          </g>

          <!-- 节点层：已点骨架节点 -->
          <g class="nodes-alloc">
            <g
              v-for="node in allocNodes"
              :key="`na-${node.id}`"
              class="node-hit"
              @mouseenter="hoveredNode = node"
              @mouseleave="hoveredNode = null"
            >
              <polygon
                v-if="node.type === 'Keystone'"
                :points="diamondPoints(node.x, node.y, u(8.5))"
                fill="#f59e0b"
                stroke="#fef3c7"
                :stroke-width="u(1.8)"
              />
              <polygon
                v-else-if="node.type === 'Mastery'"
                :points="diamondPoints(node.x, node.y, u(6.5))"
                fill="#38bdf8"
                stroke="#e0f2fe"
                :stroke-width="u(1.6)"
              />
              <rect
                v-else-if="node.type === 'Socket'"
                :x="node.x - u(5)"
                :y="node.y - u(5)"
                :width="u(10)"
                :height="u(10)"
                fill="#d97706"
                stroke="#fde68a"
                :stroke-width="u(1.5)"
              />
              <circle
                v-else
                :cx="node.x"
                :cy="node.y"
                :r="nodeRadius(node)"
                :fill="node.type === 'Notable' ? '#f59e0b' : '#d4a359'"
                :stroke="node.type === 'Notable' ? '#fef3c7' : '#78350f'"
                :stroke-width="u(node.type === 'Notable' ? 1.6 : 0.9)"
              />
            </g>
          </g>

          <!-- 职业起点方位标签 -->
          <g class="class-starts">
            <g v-for="cls in classStarts" :key="`cls-${cls.id}`">
              <circle
                :cx="cls.x"
                :cy="cls.y"
                :r="u(cls.isActive ? 11 : 8)"
                :fill="cls.isActive ? 'rgba(245, 158, 11, 0.24)' : 'rgba(51, 65, 85, 0.45)'"
                :stroke="cls.isActive ? '#fbbf24' : '#94a3b8'"
                :stroke-width="u(cls.isActive ? 2 : 1.2)"
              />
              <text
                :x="cls.x"
                :y="cls.y + u(cls.isActive ? 23 : 19)"
                text-anchor="middle"
                :font-size="u(cls.isActive ? 12 : 10.5)"
                :font-weight="cls.isActive ? 700 : 500"
                :fill="cls.isActive ? '#fde68a' : '#94a3b8'"
                class="svg-label"
              >
                {{ cls.nameZh }}{{ cls.isActive ? '（起点）' : '' }}
              </text>
            </g>
          </g>

          <!-- 局部放大时显示周边大点/关键天赋路标名 -->
          <g v-if="isZoomedIn" class="landmark-labels">
            <text
              v-for="node in landmarkNodes"
              :key="`lm-${node.id}`"
              :x="node.x"
              :y="node.y - nodeRadius(node) - u(5)"
              text-anchor="middle"
              :font-size="u(10)"
              :fill="node.alloc ? '#fcd34d' : '#94a3b8'"
              class="svg-label"
            >
              {{ node.nameZh || node.nameEn }}
            </text>
          </g>

          <!-- 目标高亮层（退 = 红色，点 = 绿色） -->
          <g class="nodes-target">
            <g
              v-for="target in targetMarkers"
              :key="`tg-${target.kind}-${target.node.id}`"
              class="node-hit"
              @mouseenter="hoveredNode = target.node"
              @mouseleave="hoveredNode = null"
            >
              <!-- 静态光晕与脉冲外环 -->
              <circle
                :cx="target.node.x"
                :cy="target.node.y"
                :r="u(17)"
                fill="none"
                :stroke="target.kind === 'remove' ? '#ef4444' : '#22c55e'"
                :stroke-width="u(2)"
                opacity="0.45"
                class="pulse-ring"
              />
              <circle
                :cx="target.node.x"
                :cy="target.node.y"
                :r="u(11)"
                :fill="target.kind === 'remove' ? 'rgba(239, 68, 68, 0.25)' : 'rgba(34, 197, 94, 0.25)'"
                :stroke="target.kind === 'remove' ? '#f87171' : '#4ade80'"
                :stroke-width="u(2.2)"
              />
              <circle
                :cx="target.node.x"
                :cy="target.node.y"
                :r="u(6.2)"
                :fill="target.kind === 'remove' ? '#ef4444' : '#22c55e'"
                stroke="#ffffff"
                :stroke-width="u(1.8)"
                :filter="target.kind === 'remove' ? 'url(#glowRed)' : 'url(#glowGreen)'"
              />

              <!-- 目标悬浮标签 -->
              <g :transform="`translate(${target.node.x}, ${targetLabelY(target)})`">
                <rect
                  :x="-targetLabelWidth(target) / 2"
                  :y="-u(15)"
                  :width="targetLabelWidth(target)"
                  :height="u(22)"
                  :rx="u(5)"
                  :fill="target.kind === 'remove' ? 'rgba(127, 29, 29, 0.94)' : 'rgba(20, 83, 45, 0.94)'"
                  :stroke="target.kind === 'remove' ? '#f87171' : '#4ade80'"
                  :stroke-width="u(1.4)"
                />
                <text
                  x="0"
                  :y="-u(0.5)"
                  text-anchor="middle"
                  :font-size="u(11.5)"
                  font-weight="700"
                  fill="#ffffff"
                  class="svg-label"
                >
                  {{ target.label }}
                </text>
              </g>
            </g>
          </g>
        </svg>

        <!-- 左下角悬停节点信息卡 -->
        <div v-if="hoveredNode" class="hover-tooltip">
          <div class="hover-title">
            <span class="hover-badge" :class="nodeBadgeClass(hoveredNode)">
              {{ nodeTypeLabel(hoveredNode) }}
            </span>
            <strong>{{ hoveredNode.nameZh || hoveredNode.nameEn }}</strong>
            <span v-if="hoveredNode.nameEn && hoveredNode.nameEn !== hoveredNode.nameZh" class="hover-en">
              {{ hoveredNode.nameEn }}
            </span>
          </div>
          <div v-if="hoveredNode.stats?.length" class="hover-stats">
            <div v-for="(s, idx) in hoveredNode.stats.slice(0, 4)" :key="idx">{{ s }}</div>
          </div>
          <div class="hover-meta">
            {{ hoveredNode.alloc ? '当前已点' : '当前未点' }}
            <template v-if="hoveredNode.cluster"> · 星团珠宝节点</template>
          </div>
        </div>

        <div class="canvas-hint">滚轮缩放 · 拖拽平移 · 悬停节点查看属性</div>
      </div>

      <!-- 底部节点明细栏（可点击跳转镜头） -->
      <div class="target-summary">
        <div
          v-for="target in targetMarkers"
          :key="`sum-${target.kind}-${target.node.id}`"
          class="target-detail-card"
          :class="target.kind"
          @click="focusSingleNode(target.node, target.kind)"
        >
          <div class="target-detail-head">
            <el-tag size="small" :type="target.kind === 'remove' ? 'danger' : 'success'" effect="dark">
              {{ target.kind === 'remove' ? '退掉' : '新点' }}
            </el-tag>
            <strong>{{ target.node.nameZh || target.node.nameEn }}</strong>
            <span v-if="target.node.nameEn && target.node.nameEn !== target.node.nameZh" class="detail-en">
              {{ target.node.nameEn }}
            </span>
            <span class="detail-region">{{ regionLabel(target.node) }}</span>
          </div>
          <div v-if="target.node.stats?.length" class="target-detail-stats">
            {{ target.node.stats.join('；') }}
          </div>
        </div>
      </div>
    </div>
  </el-dialog>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'

const props = defineProps({
  visible: Boolean,
  card: { type: Object, default: null },
  treeMap: { type: Object, default: null }
})

defineEmits(['update:visible'])

const canvasRef = ref(null)
const hoveredNode = ref(null)
const activePreset = ref('both')
const dragging = ref(false)
let dragStart = null

const viewBox = reactive({ x: -8000, y: -8000, w: 16000, h: 10000 })

const hasMapData = computed(() => Boolean(props.treeMap?.nodes?.length))

const dialogTitle = computed(() => {
  if (!props.card?.title) return '天赋树位置定位'
  return `天赋树定位 · ${props.card.title}`
})

const nodeById = computed(() => {
  const map = new Map()
  for (const n of props.treeMap?.nodes || []) {
    map.set(n.id, n)
  }
  return map
})

const removeIdSet = computed(() => new Set(props.card?.patch?.removeNodeIds || []))
const addIdSet = computed(() => new Set(props.card?.patch?.addNodeIds || []))

const removeNodes = computed(() =>
  [...removeIdSet.value].map(id => nodeById.value.get(id)).filter(Boolean)
)

const addNodes = computed(() =>
  [...addIdSet.value].map(id => nodeById.value.get(id)).filter(Boolean)
)

const targetMarkers = computed(() => [
  ...removeNodes.value.map(node => ({
    kind: 'remove',
    node,
    label: `退 · ${node.nameZh || node.nameEn}`
  })),
  ...addNodes.value.map(node => ({
    kind: 'add',
    node,
    label: `点 · ${node.nameZh || node.nameEn}`
  }))
])

const classStarts = computed(() => props.treeMap?.classStarts || [])

const bgNodes = computed(() =>
  (props.treeMap?.nodes || []).filter(n =>
    !n.alloc && n.type !== 'ClassStart' && !removeIdSet.value.has(n.id) && !addIdSet.value.has(n.id)
  )
)

const allocNodes = computed(() =>
  (props.treeMap?.nodes || []).filter(n =>
    n.alloc && n.type !== 'ClassStart' && !removeIdSet.value.has(n.id) && !addIdSet.value.has(n.id)
  )
)

const resolvedEdges = computed(() => {
  const map = nodeById.value
  const list = []
  for (const edge of props.treeMap?.edges || []) {
    const a = map.get(edge.a)
    const b = map.get(edge.b)
    if (!a || !b) continue
    let kind = null
    if (removeIdSet.value.has(edge.a) || removeIdSet.value.has(edge.b)) kind = 'remove'
    else if (addIdSet.value.has(edge.a) || addIdSet.value.has(edge.b)) kind = 'add'
    list.push({
      a: edge.a,
      b: edge.b,
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      alloc: edge.alloc,
      kind
    })
  }
  return list
})

const unallocEdges = computed(() => resolvedEdges.value.filter(e => !e.alloc && !e.kind))
const allocEdges = computed(() => resolvedEdges.value.filter(e => e.alloc && !e.kind))
const targetEdges = computed(() => resolvedEdges.value.filter(e => Boolean(e.kind)))

const fullBounds = computed(() => {
  const b = props.treeMap?.bounds
  if (b && Number.isFinite(b.minX) && Number.isFinite(b.maxX)) return b
  let minX = -6000
  let maxX = 6000
  let minY = -6000
  let maxY = 6000
  const nodes = props.treeMap?.nodes || []
  if (nodes.length) {
    minX = Infinity
    maxX = -Infinity
    minY = Infinity
    maxY = -Infinity
    for (const n of nodes) {
      if (n.x < minX) minX = n.x
      if (n.x > maxX) maxX = n.x
      if (n.y < minY) minY = n.y
      if (n.y > maxY) maxY = n.y
    }
  }
  return { minX, maxX, minY, maxY }
})

const guideRadius = computed(() => {
  const b = fullBounds.value
  return Math.max(Math.abs(b.minX), Math.abs(b.maxX), Math.abs(b.minY), Math.abs(b.maxY), 6000) * 0.92
})

const isZoomedIn = computed(() => {
  const fullW = Math.max(fullBounds.value.maxX - fullBounds.value.minX, 1)
  return viewBox.w < fullW * 0.62
})

// 仅在局部放大时显示视野内的核心大点/关键天赋路标，避免文字重叠
const landmarkNodes = computed(() => {
  if (!isZoomedIn.value) return []
  const pad = viewBox.w * 0.05
  const xMin = viewBox.x - pad
  const xMax = viewBox.x + viewBox.w + pad
  const yMin = viewBox.y - pad
  const yMax = viewBox.y + viewBox.h + pad
  const candidates = (props.treeMap?.nodes || []).filter(n =>
    (n.type === 'Notable' || n.type === 'Keystone') &&
    !removeIdSet.value.has(n.id) &&
    !addIdSet.value.has(n.id) &&
    n.x >= xMin && n.x <= xMax && n.y >= yMin && n.y <= yMax
  )
  // 优先已点大点，并限制最多显示 16 个防止拥挤
  candidates.sort((a, b) => Number(b.alloc) - Number(a.alloc))
  return candidates.slice(0, 16)
})

// 屏幕恒定比例换算单位（按 820px 宽画布基准）
function u(px) {
  return (viewBox.w / 820) * px
}

function nodeRadius(node) {
  if (node.type === 'Notable') return u(node.alloc ? 5.6 : 4.4)
  if (node.type === 'Mastery') return u(5.2)
  return u(node.alloc ? 3.2 : 2.3)
}

function diamondPoints(cx, cy, r) {
  return `${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`
}

function targetLabelWidth(target) {
  const text = target.label || ''
  let units = 0
  for (const ch of text) {
    units += /[\u4e00-\u9fff]/.test(ch) ? 12 : 7
  }
  return u(Math.max(units + 20, 68))
}

function targetLabelY(target) {
  if (target.kind === 'add' && removeNodes.value.length) {
    const closeToRemove = removeNodes.value.some(r =>
      Math.abs(r.x - target.node.x) < u(110) && Math.abs(r.y - target.node.y) < u(55)
    )
    if (closeToRemove) return target.node.y + u(34)
  }
  return target.node.y - u(24)
}

function setViewToBox(minX, maxX, minY, maxY, minSpan = 2600) {
  const aspect = 820 / 480
  let w = Math.max(maxX - minX, minSpan)
  let h = Math.max(maxY - minY, minSpan / aspect)
  if (w / h > aspect) {
    h = w / aspect
  } else {
    w = h * aspect
  }
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  viewBox.x = cx - w / 2
  viewBox.y = cy - h / 2
  viewBox.w = w
  viewBox.h = h
}

function focusSingleNode(node, presetName) {
  if (!node) return
  activePreset.value = presetName
  const span = 2800
  setViewToBox(node.x - span / 2, node.x + span / 2, node.y - span / 2, node.y + span / 2, span)
}

function focusTarget(preset) {
  activePreset.value = preset
  if (preset === 'full') {
    const b = fullBounds.value
    const padX = (b.maxX - b.minX) * 0.08
    const padY = (b.maxY - b.minY) * 0.1
    setViewToBox(b.minX - padX, b.maxX + padX, b.minY - padY, b.maxY + padY, 4000)
    return
  }
  const targets = preset === 'remove'
    ? removeNodes.value
    : preset === 'add'
      ? addNodes.value
      : [...removeNodes.value, ...addNodes.value]

  if (!targets.length) {
    focusTarget('full')
    return
  }
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const n of targets) {
    if (n.x < minX) minX = n.x
    if (n.x > maxX) maxX = n.x
    if (n.y < minY) minY = n.y
    if (n.y > maxY) maxY = n.y
  }
  const dx = maxX - minX
  const dy = maxY - minY
  const pad = Math.max(dx, dy, 1600) * 0.42
  setViewToBox(minX - pad, maxX + pad, minY - pad, maxY + pad, 2900)
}

function zoomBy(factor, anchorX = null, anchorY = null) {
  const fullW = Math.max(fullBounds.value.maxX - fullBounds.value.minX, 6000) * 1.4
  const nextW = Math.min(Math.max(viewBox.w * factor, 900), fullW)
  const actualFactor = nextW / viewBox.w
  const nextH = viewBox.h * actualFactor
  const cx = anchorX ?? (viewBox.x + viewBox.w / 2)
  const cy = anchorY ?? (viewBox.y + viewBox.h / 2)
  viewBox.x = cx - (cx - viewBox.x) * actualFactor
  viewBox.y = cy - (cy - viewBox.y) * actualFactor
  viewBox.w = nextW
  viewBox.h = nextH
}

function onWheel(e) {
  const rect = canvasRef.value?.getBoundingClientRect()
  if (!rect || !rect.width || !rect.height) return
  const rx = (e.clientX - rect.left) / rect.width
  const ry = (e.clientY - rect.top) / rect.height
  const anchorX = viewBox.x + rx * viewBox.w
  const anchorY = viewBox.y + ry * viewBox.h
  zoomBy(e.deltaY > 0 ? 1.18 : 0.85, anchorX, anchorY)
}

function onMouseDown(e) {
  if (e.button !== 0) return
  dragging.value = true
  dragStart = { x: e.clientX, y: e.clientY, vx: viewBox.x, vy: viewBox.y }
}

function onMouseMove(e) {
  if (!dragging.value || !dragStart) return
  const rect = canvasRef.value?.getBoundingClientRect()
  if (!rect || !rect.width || !rect.height) return
  const dx = ((e.clientX - dragStart.x) / rect.width) * viewBox.w
  const dy = ((e.clientY - dragStart.y) / rect.height) * viewBox.h
  viewBox.x = dragStart.vx - dx
  viewBox.y = dragStart.vy - dy
}

function onMouseUp() {
  dragging.value = false
  dragStart = null
}

function onMouseLeave() {
  dragging.value = false
  dragStart = null
  hoveredNode.value = null
}

function nodeTypeLabel(node) {
  if (node.type === 'Keystone') return '关键天赋'
  if (node.type === 'Notable') return '核心大点'
  if (node.type === 'Mastery') return '专精'
  if (node.type === 'Socket') return '珠宝孔'
  return '天赋小点'
}

function nodeBadgeClass(node) {
  if (removeIdSet.value.has(node.id)) return 'badge-remove'
  if (addIdSet.value.has(node.id)) return 'badge-add'
  if (node.type === 'Keystone') return 'badge-keystone'
  if (node.type === 'Notable') return 'badge-notable'
  if (node.type === 'Mastery') return 'badge-mastery'
  return 'badge-normal'
}

function regionLabel(node) {
  if (!node) return ''
  if (node.cluster) return '星团珠宝内'
  const dist = Math.hypot(node.x, node.y)
  if (dist < 1400) return '中心 · 贵族区'
  // 找最近的职业起点（除贵族外优先外圈 6 职业）
  let nearest = null
  let bestDist = Infinity
  for (const cls of classStarts.value) {
    if (cls.nameEn === 'Scion') continue
    const d = Math.hypot(node.x - cls.x, node.y - cls.y)
    if (d < bestDist) {
      bestDist = d
      nearest = cls
    }
  }
  const angle = (Math.atan2(node.y, node.x) * 180) / Math.PI
  let dir = '右侧'
  if (angle >= -112.5 && angle < -67.5) dir = '正上方'
  else if (angle >= -67.5 && angle < -22.5) dir = '右上方'
  else if (angle >= -22.5 && angle < 22.5) dir = '正右侧'
  else if (angle >= 22.5 && angle < 67.5) dir = '右下方'
  else if (angle >= 67.5 && angle < 112.5) dir = '正下方'
  else if (angle >= 112.5 && angle < 157.5) dir = '左下方'
  else if (angle >= -157.5 && angle < -112.5) dir = '左上方'
  else dir = '正左侧'
  return nearest ? `${dir} · ${nearest.nameZh}区附近` : dir
}

watch(
  () => [props.visible, props.card?.id, props.treeMap],
  ([vis]) => {
    if (!vis || !hasMapData.value) return
    hoveredNode.value = null
    if (removeNodes.value.length && addNodes.value.length) {
      focusTarget('both')
    } else if (addNodes.value.length) {
      focusTarget('add')
    } else if (removeNodes.value.length) {
      focusTarget('remove')
    } else {
      focusTarget('full')
    }
  },
  { immediate: true }
)
</script>

<style scoped lang="less">
.locator-empty {
  padding: 28px 16px;
  text-align: center;
  color: var(--text-secondary);
  font-size: 13px;
}
.locator-shell {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.locator-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.locator-legend {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  font-size: 12.5px;
  color: var(--text-secondary);
}
.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.dot {
  display: inline-block;
  width: 9px;
  height: 9px;
  border-radius: 50%;
}
.dot-remove { background: #ef4444; box-shadow: 0 0 6px rgba(239, 68, 68, 0.7); }
.dot-add { background: #22c55e; box-shadow: 0 0 6px rgba(34, 197, 94, 0.7); }
.dot-alloc { background: #e5b869; }
.dot-unalloc { background: #475569; border: 1px solid #94a3b8; }

.locator-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}

.locator-canvas {
  position: relative;
  width: 100%;
  height: clamp(280px, 54vh, 480px);
  border-radius: 10px;
  border: 1px solid var(--border-base);
  overflow: hidden;
  background: #0b0f16;
  cursor: grab;
  user-select: none;
}
.locator-canvas.dragging {
  cursor: grabbing;
}
.tree-svg {
  width: 100%;
  height: 100%;
  display: block;
}
.node-hit {
  cursor: pointer;
}
.svg-label {
  pointer-events: none;
  paint-order: stroke;
  stroke: rgba(11, 15, 22, 0.88);
  stroke-width: 3px;
  vector-effect: non-scaling-stroke;
  stroke-linejoin: round;
}
.pulse-ring {
  animation: locatorPulse 1.8s ease-out infinite;
}
@keyframes locatorPulse {
  0% { opacity: 0.85; }
  70% { opacity: 0.15; }
  100% { opacity: 0.85; }
}

.hover-tooltip {
  position: absolute;
  left: 12px;
  bottom: 12px;
  max-width: 340px;
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.94);
  border: 1px solid rgba(148, 163, 184, 0.35);
  color: #f8fafc;
  font-size: 12px;
  pointer-events: none;
  backdrop-filter: blur(6px);
}
.hover-title {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 13px;
}
.hover-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.5;
  color: #ffffff;
}
.hover-badge.badge-remove { background: #dc2626; }
.hover-badge.badge-add { background: #16a34a; }
.hover-badge.badge-keystone { background: #d97706; }
.hover-badge.badge-notable { background: #2563eb; }
.hover-badge.badge-mastery { background: #0284c7; }
.hover-badge.badge-normal { background: #475569; }
.hover-en {
  font-size: 11.5px;
  color: #94a3b8;
}
.hover-stats {
  margin-top: 6px;
  color: #cbd5e1;
  line-height: 1.5;
}
.hover-meta {
  margin-top: 5px;
  font-size: 11px;
  color: #94a3b8;
}

.canvas-hint {
  position: absolute;
  right: 12px;
  bottom: 10px;
  font-size: 11px;
  color: rgba(148, 163, 184, 0.78);
  pointer-events: none;
}

.target-summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 8px;
}
.target-detail-card {
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--bg-secondary);
  cursor: pointer;
  transition: border-color 0.15s, background-color 0.15s;
}
.target-detail-card.remove:hover {
  border-color: #ef4444;
}
.target-detail-card.add:hover {
  border-color: #22c55e;
}
.target-detail-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--text-primary);
}
.detail-en {
  font-size: 11.5px;
  color: var(--text-secondary);
}
.detail-region {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--text-secondary);
}
.target-detail-stats {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.45;
}
</style>
