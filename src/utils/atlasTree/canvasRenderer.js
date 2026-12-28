/**
 * PoE 3.30 异界天赋盘 Canvas 2D 高清渲染引擎。
 * 特性：
 * - 100% 离线 9 张官方雪碧图裁剪绘制（零外链 CDN）；
 * - 静态星云底图、149 组群组底纹、149 机制中心徽标与起点徽标离屏缓存，确保 60fps 丝滑平移缩放；
 * - 精确绘制 straight 直线边、同轨与 37 组偏移 arc 圆弧边、wormhole 跨区跳跃点虚线边；
 * - 同时支持主界面完整交互模式与迷你参考窗只读高亮模式（压暗未点节点、加粗提亮已点路径）。
 */

import { getNodeSelectedVariantShortLabel } from './graph.js'

const WORLD_PADDING = 1150
const CACHE_MAX_DIM = 2048

export function getNodeHitRadius(node) {
  if (!node) return 54
  if (node.isStart) return 155
  if (node.isWormhole) return 128
  if (node.isKeystone) return 108
  if (node.isNotable || node.isVariant) return 80
  return 56
}

/**
 * 在世界坐标下定位鼠标命中的最近节点（优先大点/基石/跳跃点）。
 */
export function hitTestAtlasNode(graph, worldX, worldY, hitScaleBoost = 1) {
  if (!graph) return null
  let best = null
  let bestScore = Infinity

  for (const id of graph.allocatableIds) {
    const node = graph.nodes.get(id)
    if (!node) continue
    const r = getNodeHitRadius(node) * hitScaleBoost
    const dx = worldX - node.x
    const dy = worldY - node.y
    const distSq = dx * dx + dy * dy
    if (distSq <= r * r) {
      // 优先靠近圆心且偏向核心大点
      const score = Math.sqrt(distSq) - (node.isMajor ? 14 : 0)
      if (score < bestScore) {
        bestScore = score
        best = node
      }
    }
  }
  return best
}

function resolveSpriteCoord(graph, spriteKeys, coordKey) {
  if (!graph?.sprites || !coordKey) return null
  for (const key of spriteKeys) {
    const meta = graph.sprites[key]
    if (meta?.coords?.[coordKey]) {
      return {
        meta,
        coord: meta.coords[coordKey]
      }
    }
  }
  return null
}

function drawSpriteCentered(ctx, sprites, meta, coord, wx, wy, scaleMultiplier = 1, alpha = 1) {
  if (!meta || !coord) return false
  const img = sprites?.[meta.file]
  if (!img) return false
  const zoom = Number(meta.zoom) || 0.5
  const dw = (coord.w / zoom) * scaleMultiplier
  const dh = (coord.h / zoom) * scaleMultiplier
  if (alpha < 1) {
    ctx.save()
    ctx.globalAlpha *= alpha
    ctx.drawImage(img, coord.x, coord.y, coord.w, coord.h, wx - dw / 2, wy - dh / 2, dw, dh)
    ctx.restore()
  } else {
    ctx.drawImage(img, coord.x, coord.y, coord.w, coord.h, wx - dw / 2, wy - dh / 2, dw, dh)
  }
  return true
}

/**
 * 构建静态底图离屏缓存（星云底图 + 149 群组底纹 + 149 机制中心 Mastery 徽标 + 起点徽标）。
 */
export function createStaticBackdropCache(graph, sprites, { readonly = false } = {}) {
  if (!graph || typeof document === 'undefined') return null

  const worldX = graph.bounds.minX - WORLD_PADDING
  const worldY = graph.bounds.minY - WORLD_PADDING
  const worldW = (graph.bounds.maxX - graph.bounds.minX) + WORLD_PADDING * 2
  const worldH = (graph.bounds.maxY - graph.bounds.minY) + WORLD_PADDING * 2

  const cacheScale = CACHE_MAX_DIM / Math.max(worldW, worldH)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(worldW * cacheScale))
  canvas.height = Math.max(1, Math.round(worldH * cacheScale))

  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  ctx.save()
  ctx.fillStyle = readonly ? '#06070a' : '#080b10'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  ctx.scale(cacheScale, cacheScale)
  ctx.translate(-worldX, -worldY)

  // 1. 平铺基础星尘纹理 background-4.png
  const tileMeta = graph.sprites?.background
  const tileImg = tileMeta ? sprites?.[tileMeta.file] : null
  if (tileImg) {
    ctx.save()
    ctx.globalAlpha = readonly ? 0.28 : 0.42
    const tileStep = 256
    const startX = Math.floor(worldX / tileStep) * tileStep
    const startY = Math.floor(worldY / tileStep) * tileStep
    for (let x = startX; x < worldX + worldW; x += tileStep) {
      for (let y = startY; y < worldY + worldH; y += tileStep) {
        ctx.drawImage(tileImg, x, y, tileStep, tileStep)
      }
    }
    ctx.restore()
  }

  // 2. 绘制 3.30 官方异界星云底图 atlas-background-4.webp
  const atlasBgMeta = graph.sprites?.atlasBackground
  const atlasBgCoord = atlasBgMeta?.coords?.AtlasPassiveBackground
  const atlasBgImg = atlasBgMeta ? sprites?.[atlasBgMeta.file] : null
  if (atlasBgImg && atlasBgCoord) {
    const cx = (graph.bounds.minX + graph.bounds.maxX) / 2
    const cy = (graph.bounds.minY + graph.bounds.maxY) / 2
    const span = Math.max(
      graph.bounds.maxX - graph.bounds.minX,
      graph.bounds.maxY - graph.bounds.minY
    ) * 1.08
    ctx.save()
    ctx.globalAlpha = readonly ? 0.42 : 0.82
    ctx.drawImage(
      atlasBgImg,
      atlasBgCoord.x,
      atlasBgCoord.y,
      atlasBgCoord.w,
      atlasBgCoord.h,
      cx - span / 2,
      cy - span / 2,
      span,
      span
    )
    ctx.restore()
  }

  // 3. 绘制全部群组底纹 atlas-group-background-4.webp
  const groupBgMeta = graph.sprites?.groupBackground
  if (groupBgMeta && sprites?.[groupBgMeta.file]) {
    ctx.save()
    ctx.globalAlpha = readonly ? 0.34 : 0.78
    for (const group of Object.values(graph.groups || {})) {
      const bg = group?.background
      if (!bg?.image) continue
      const coord = groupBgMeta.coords?.[bg.image]
      if (!coord) continue
      const gx = group.x + (Number(bg.offsetX) || 0)
      const gy = group.y + (Number(bg.offsetY) || 0)
      drawSpriteCentered(ctx, sprites, groupBgMeta, coord, gx, gy, 1, 1)
    }
    ctx.restore()
  }

  // 4. 绘制全部 149 个机制中心 Mastery 徽标 atlas-mastery-4.webp
  const masteryMeta = graph.sprites?.mastery
  if (masteryMeta && sprites?.[masteryMeta.file]) {
    ctx.save()
    ctx.globalAlpha = readonly ? 0.28 : 0.68
    for (const id of graph.masteryIds || []) {
      const node = graph.nodes.get(id)
      if (!node?.icon) continue
      const coord = masteryMeta.coords?.[node.icon]
      if (!coord) continue
      drawSpriteCentered(ctx, sprites, masteryMeta, coord, node.x, node.y, 1, 1)
    }
    ctx.restore()
  }

  // 5. 绘制起点徽标 AtlasPassiveSkillScreenStart
  const startNode = graph.getNode(graph.startNodeId)
  const startMeta = graph.sprites?.startNode
  const startCoord = startMeta?.coords?.AtlasPassiveSkillScreenStart
  if (startNode && startMeta && startCoord) {
    drawSpriteCentered(ctx, sprites, startMeta, startCoord, startNode.x, startNode.y, 1, readonly ? 0.85 : 0.96)
  }

  ctx.restore()

  return {
    canvas,
    worldX,
    worldY,
    worldW,
    worldH
  }
}

function traceEdgePath(ctx, graph, edge) {
  const fromNode = graph.nodes.get(edge.from)
  const toNode = graph.nodes.get(edge.to)
  if (!fromNode || !toNode) return false

  if (edge.kind === 'arc' && edge.arc && edge.arc.radius > 0) {
    ctx.moveTo(
      edge.arc.cx + edge.arc.radius * Math.cos(edge.arc.startAngle),
      edge.arc.cy + edge.arc.radius * Math.sin(edge.arc.startAngle)
    )
    ctx.arc(edge.arc.cx, edge.arc.cy, edge.arc.radius, edge.arc.startAngle, edge.arc.endAngle, false)
    return true
  }

  ctx.moveTo(fromNode.x, fromNode.y)
  ctx.lineTo(toNode.x, toNode.y)
  return true
}

function buildEdgeKey(a, b) {
  return Number(a) < Number(b) ? `${a}-${b}` : `${b}-${a}`
}

/**
 * 渲染一帧完整的异界天赋盘。
 */
export function renderAtlasTreeFrame(ctx, state) {
  const {
    width,
    height,
    dpr,
    graph,
    sprites,
    backdropCache,
    camera,
    allocatedSet,
    excludedSet = null,
    variants = null,
    hoverPath = [],
    hoveredNodeId = null,
    searchMatchSet = null,
    focusedNodeId = null,
    selectedVariantNodeId = null,
    readonly = false,
    lang = 'zh',
    lineTextureReady = false
  } = state

  if (!ctx || !graph || width <= 0 || height <= 0) return

  const scale = camera.scale
  const startId = graph.startNodeId
  const isNodeActive = (id) => id === startId || allocatedSet.has(id)

  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = readonly ? '#06070a' : '#080b10'
  ctx.fillRect(0, 0, width, height)

  // 世界坐标变换：screen = world * scale + offset
  ctx.translate(camera.offsetX, camera.offsetY)
  ctx.scale(scale, scale)

  // 1. 静态缓存底图（星云 + 群组底纹 + Mastery 徽标 + 起点）
  if (backdropCache?.canvas) {
    ctx.drawImage(
      backdropCache.canvas,
      backdropCache.worldX,
      backdropCache.worldY,
      backdropCache.worldW,
      backdropCache.worldH
    )
  }

  // 2. 已激活星团的 Mastery 炫光贴图（atlas-mastery-overlay.webp，真实使用第 9 张雪碧图）
  const masteryOverlayMeta = graph.sprites?.masteryOverlay
  if (masteryOverlayMeta && sprites?.[masteryOverlayMeta.file]) {
    const activeGroupIds = new Set()
    for (const id of allocatedSet) {
      const node = graph.nodes.get(id)
      if (node && (node.isNotable || node.isKeystone || node.isVariant)) {
        activeGroupIds.add(node.group)
      }
    }
    if (activeGroupIds.size > 0) {
      ctx.save()
      ctx.globalAlpha = readonly ? 0.5 : 0.42
      for (const mId of graph.masteryIds || []) {
        const mNode = graph.nodes.get(mId)
        if (!mNode || !activeGroupIds.has(mNode.group)) continue
        const coord = masteryOverlayMeta.coords?.[mNode.icon]
        if (coord) {
          drawSpriteCentered(ctx, sprites, masteryOverlayMeta, coord, mNode.x, mNode.y, 1, 1)
        }
      }
      ctx.restore()
    }
  }

  // 3. 连线层：未点连线 -> 跳跃点虚线 -> 已点亮金线 -> 悬停最短路径预览
  const hoverPathEdgeKeys = new Set()
  if (hoverPath && hoverPath.length > 0 && !readonly) {
    const activePlusPath = new Set([startId, ...allocatedSet])
    for (let i = 0; i < hoverPath.length; i += 1) {
      const target = hoverPath[i]
      const targetNode = graph.nodes.get(target)
      if (!targetNode) continue
      // 找到该路径步的前驱连接边（优先前一个路径节点，否则已点邻接节点）
      const prevInPath = i > 0 ? hoverPath[i - 1] : null
      if (prevInPath && targetNode.neighbors.includes(prevInPath)) {
        hoverPathEdgeKeys.add(buildEdgeKey(prevInPath, target))
      } else {
        const anchor = targetNode.neighbors.find((nb) => activePlusPath.has(nb))
        if (anchor) hoverPathEdgeKeys.add(buildEdgeKey(anchor, target))
      }
      activePlusPath.add(target)
    }
  }

  const unallocatedEdges = []
  const allocatedEdges = []
  const wormholeEdges = []
  const previewEdges = []

  for (const edge of graph.edges) {
    if (hoverPathEdgeKeys.has(edge.id)) {
      previewEdges.push(edge)
      continue
    }
    if (edge.kind === 'wormhole') {
      wormholeEdges.push(edge)
      continue
    }
    if (isNodeActive(edge.from) && isNodeActive(edge.to)) {
      allocatedEdges.push(edge)
    } else {
      unallocatedEdges.push(edge)
    }
  }

  // 3a. 未点亮普通/圆弧连线
  ctx.save()
  ctx.lineCap = 'round'
  ctx.beginPath()
  for (const edge of unallocatedEdges) {
    traceEdgePath(ctx, graph, edge)
  }
  ctx.strokeStyle = readonly ? 'rgba(118, 106, 90, 0.22)' : 'rgba(136, 122, 100, 0.44)'
  ctx.lineWidth = Math.max(readonly ? 10 : 12, (readonly ? 0.9 : 1.15) / scale)
  ctx.stroke()
  ctx.restore()

  // 3b. 跨区跳跃点虚线边（wormhole）
  for (const edge of wormholeEdges) {
    const active = isNodeActive(edge.from) && isNodeActive(edge.to)
    const fromNode = graph.nodes.get(edge.from)
    const toNode = graph.nodes.get(edge.to)
    if (!fromNode || !toNode) continue
    ctx.save()
    ctx.beginPath()
    const midX = (fromNode.x + toNode.x) / 2
    const midY = (fromNode.y + toNode.y) / 2 - 420
    ctx.moveTo(fromNode.x, fromNode.y)
    ctx.quadraticCurveTo(midX, midY, toNode.x, toNode.y)
    ctx.setLineDash([70, 50])
    ctx.strokeStyle = active
      ? (readonly ? 'rgba(132, 232, 255, 0.95)' : 'rgba(122, 224, 255, 0.88)')
      : (readonly ? 'rgba(104, 152, 186, 0.22)' : 'rgba(108, 168, 210, 0.42)')
    ctx.lineWidth = active
      ? Math.max(20, 2.2 / scale)
      : Math.max(12, 1.1 / scale)
    ctx.stroke()
    ctx.restore()
  }

  // 3c. 已点亮路径（双层古铜金光晕，可选叠加 line 雪碧图色阶）
  if (allocatedEdges.length > 0) {
    ctx.save()
    ctx.lineCap = 'round'
    ctx.beginPath()
    for (const edge of allocatedEdges) {
      traceEdgePath(ctx, graph, edge)
    }
    ctx.strokeStyle = readonly ? 'rgba(255, 198, 72, 0.38)' : 'rgba(235, 184, 78, 0.34)'
    ctx.lineWidth = Math.max(readonly ? 32 : 34, (readonly ? 3.5 : 3.6) / scale)
    ctx.stroke()

    ctx.strokeStyle = readonly
      ? '#ffd978'
      : (lineTextureReady ? '#f5cc74' : '#edc164')
    ctx.lineWidth = Math.max(readonly ? 16 : 16, (readonly ? 1.85 : 1.8) / scale)
    ctx.stroke()
    ctx.restore()
  }

  // 3d. 悬停最短路径预览（青金虚线）
  if (previewEdges.length > 0) {
    ctx.save()
    ctx.lineCap = 'round'
    ctx.setLineDash([44, 30])
    ctx.beginPath()
    for (const edge of previewEdges) {
      traceEdgePath(ctx, graph, edge)
    }
    ctx.strokeStyle = 'rgba(102, 224, 255, 0.92)'
    ctx.lineWidth = Math.max(22, 2.4 / scale)
    ctx.stroke()
    ctx.restore()
  }

  // 4. 计算可立即点亮（与已点树相邻）节点集合
  const canAllocateSet = new Set()
  if (!readonly) {
    const activeRoots = [startId, ...allocatedSet]
    for (const id of activeRoots) {
      for (const nb of graph.adjacency.get(id) || []) {
        if (!isNodeActive(nb)) canAllocateSet.add(nb)
      }
    }
  }

  // 5. 节点分层排序渲染：未点小点 -> 未点大点/基石 -> 已点小点 -> 已点大点/基石/跳跃点
  const layer0 = []
  const layer1 = []
  const layer2 = []
  const layer3 = []

  for (const id of graph.allocatableIds) {
    if (id === startId) continue
    const node = graph.nodes.get(id)
    if (!node) continue
    const active = allocatedSet.has(id)
    if (!active && !node.isMajor && !node.isWormhole) layer0.push(node)
    else if (!active) layer1.push(node)
    else if (!node.isMajor && !node.isWormhole) layer2.push(node)
    else layer3.push(node)
  }

  const frameMeta = graph.sprites?.frame
  const hoverPathSet = new Set(hoverPath || [])

  const drawSingleNode = (node) => {
    const active = allocatedSet.has(node.id)
    const isExcluded = Boolean(!readonly && excludedSet?.has(node.id))
    const canAlloc = !isExcluded && canAllocateSet.has(node.id)
    const inPreview = hoverPathSet.has(node.id)
    const isHovered = hoveredNodeId === node.id
    const isSearchHit = Boolean(searchMatchSet?.has(node.id))
    const isFocused = focusedNodeId === node.id || selectedVariantNodeId === node.id

    const alpha = active
      ? 1
      : isExcluded
        ? (isHovered ? 0.92 : 0.5)
        : (inPreview || isHovered || isSearchHit || isFocused)
          ? 0.96
          : (readonly ? 0.24 : 0.78)

    ctx.save()
    ctx.globalAlpha = alpha

    // 已点大点/基石/跳跃点的暖金光晕（迷你参考窗中更醒目）
    if (active && (node.isMajor || node.isWormhole || readonly)) {
      const glowR = node.isKeystone
        ? 130
        : node.isWormhole
          ? 148
          : node.isNotable
            ? 98
            : 66
      const grad = ctx.createRadialGradient(node.x, node.y, glowR * 0.2, node.x, node.y, glowR)
      grad.addColorStop(0, readonly ? 'rgba(255, 214, 108, 0.52)' : 'rgba(245, 198, 92, 0.34)')
      grad.addColorStop(1, 'rgba(245, 198, 92, 0)')
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(node.x, node.y, glowR, 0, Math.PI * 2)
      ctx.fill()
    }

    // 5a. 绘制节点真实图标雪碧图
    let iconInfo = null
    if (node.isWormhole) {
      iconInfo = resolveSpriteCoord(
        graph,
        active ? ['wormholeActive'] : ['wormholeInactive'],
        'Wormhole'
      )
    } else if (node.isKeystone) {
      iconInfo = resolveSpriteCoord(
        graph,
        active ? ['keystoneActive', 'notableActive'] : ['keystoneInactive', 'notableInactive'],
        node.icon
      )
    } else if (node.isNotable) {
      // 注意：3.30 的 19 个变体大点图标位于 keystoneActive/keystoneInactive 表中，按顺序回退确保 100% 命中
      iconInfo = resolveSpriteCoord(
        graph,
        active
          ? ['notableActive', 'keystoneActive', 'normalActive']
          : ['notableInactive', 'keystoneInactive', 'normalInactive'],
        node.icon
      )
    } else {
      iconInfo = resolveSpriteCoord(
        graph,
        active ? ['normalActive', 'notableActive'] : ['normalInactive', 'notableInactive'],
        node.icon
      )
    }

    const iconClipR = node.isWormhole
      ? 86
      : node.isKeystone
        ? 72
        : node.isNotable
          ? 52
          : 35

    if (iconInfo && sprites?.[iconInfo.meta.file]) {
      ctx.save()
      ctx.beginPath()
      ctx.arc(node.x, node.y, iconClipR, 0, Math.PI * 2)
      ctx.clip()
      const iconScale = (node.isNotable && iconInfo.meta.coords?.[node.icon]?.w > 60) ? 0.78 : 1
      drawSpriteCentered(ctx, sprites, iconInfo.meta, iconInfo.coord, node.x, node.y, iconScale, 1)
      ctx.restore()
    } else {
      // 极少数未加载完时的纯色回退圆点
      ctx.fillStyle = active ? '#d6aa55' : '#2c333d'
      ctx.beginPath()
      ctx.arc(node.x, node.y, iconClipR, 0, Math.PI * 2)
      ctx.fill()
    }

    // 5b. 绘制节点真实金属边框雪碧图 atlas-frame-4.webp
    let frameKey = 'PSSkillFrame'
    if (node.isWormhole) {
      frameKey = active
        ? 'WormholeFrameAllocated'
        : isHovered
          ? 'WormholeFrameHighlight'
          : canAlloc
            ? 'WormholeFrameCanAllocate'
            : 'WormholeFrameUnallocated'
    } else if (node.isKeystone) {
      frameKey = active
        ? 'KeystoneFrameAllocated'
        : canAlloc
          ? 'KeystoneFrameCanAllocate'
          : 'KeystoneFrameUnallocated'
    } else if (node.isNotable) {
      frameKey = active
        ? 'NotableFrameAllocated'
        : canAlloc
          ? 'NotableFrameCanAllocate'
          : 'NotableFrameUnallocated'
    } else {
      frameKey = active
        ? 'PSSkillFrameActive'
        : (canAlloc || isHovered)
          ? 'PSSkillFrameHighlighted'
          : 'PSSkillFrame'
    }

    const frameCoord = frameMeta?.coords?.[frameKey]
    if (frameMeta && frameCoord && sprites?.[frameMeta.file]) {
      drawSpriteCentered(ctx, sprites, frameMeta, frameCoord, node.x, node.y, 1, 1)
    }

    // 5c. 33 个多选变体大点标识（菱形徽记，便于识别可点开切换变体）
    if (node.isVariant) {
      const pipY = node.y + (node.isKeystone ? 86 : 64)
      const pipSize = 18
      ctx.save()
      ctx.beginPath()
      ctx.moveTo(node.x, pipY - pipSize)
      ctx.lineTo(node.x + pipSize, pipY)
      ctx.lineTo(node.x, pipY + pipSize)
      ctx.lineTo(node.x - pipSize, pipY)
      ctx.closePath()
      ctx.fillStyle = active ? '#52d6f4' : '#8598a8'
      ctx.fill()
      ctx.lineWidth = Math.max(5, 0.9 / scale)
      ctx.strokeStyle = '#0a0e14'
      ctx.stroke()
      ctx.restore()
    }

    ctx.restore()

    // 5c-ex. 右键排除节点红色禁用圈 + 斜杠标记（仅交互主大盘）
    if (isExcluded) {
      const exR = Math.max(46, getNodeHitRadius(node) * 0.78)
      const slash = exR * 0.707
      ctx.save()
      ctx.fillStyle = 'rgba(34, 8, 10, 0.68)'
      ctx.beginPath()
      ctx.arc(node.x, node.y, exR, 0, Math.PI * 2)
      ctx.fill()

      ctx.strokeStyle = '#ff5c5c'
      ctx.lineWidth = Math.max(12, 2.2 / scale)
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.arc(node.x, node.y, exR, 0, Math.PI * 2)
      ctx.stroke()

      ctx.beginPath()
      ctx.moveTo(node.x - slash, node.y - slash)
      ctx.lineTo(node.x + slash, node.y + slash)
      ctx.stroke()
      ctx.restore()
    }

    // 5d. 搜索命中 / 聚焦 / 悬停 / 预览外环
    if (isFocused) {
      ctx.save()
      ctx.strokeStyle = '#ffdf78'
      ctx.lineWidth = Math.max(24, 3.2 / scale)
      ctx.beginPath()
      ctx.arc(node.x, node.y, getNodeHitRadius(node) + 34, 0, Math.PI * 2)
      ctx.stroke()
      ctx.strokeStyle = 'rgba(82, 214, 244, 0.95)'
      ctx.lineWidth = Math.max(16, 2.0 / scale)
      ctx.beginPath()
      ctx.arc(node.x, node.y, getNodeHitRadius(node) + 64, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    } else if (isSearchHit) {
      ctx.save()
      ctx.strokeStyle = '#52d6f4'
      ctx.lineWidth = Math.max(20, 2.6 / scale)
      ctx.beginPath()
      ctx.arc(node.x, node.y, getNodeHitRadius(node) + 26, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    } else if (isHovered || inPreview) {
      ctx.save()
      ctx.strokeStyle = isHovered ? '#ffe89a' : 'rgba(102, 224, 255, 0.85)'
      ctx.lineWidth = Math.max(14, 1.9 / scale)
      ctx.beginPath()
      ctx.arc(node.x, node.y, getNodeHitRadius(node) + 18, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    }
  }

  for (const node of layer0) drawSingleNode(node)
  for (const node of layer1) drawSingleNode(node)
  for (const node of layer2) drawSingleNode(node)
  for (const node of layer3) drawSingleNode(node)

  // 6. 缩放可读标签：放大到可读比例时，为已点基石/核心大点绘制清晰双语短标签（多选变体自动附带已选变体名）
  const showLabels = scale >= 0.095
  if (showLabels) {
    ctx.save()
    const fontSizeWorld = Math.max(54, Math.min(110, 12 / scale))
    ctx.font = `600 ${fontSizeWorld}px "Segoe UI Variable", "Microsoft YaHei UI", sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'

    for (const node of layer3) {
      const baseLabel = lang === 'en' ? (node.nameEn || node.name) : (node.name || node.nameEn)
      if (!baseLabel) continue
      const variantShort = node.isVariant ? getNodeSelectedVariantShortLabel(node, variants, lang) : ''
      const label = variantShort ? `${baseLabel} · ${variantShort}` : baseLabel
      const yOffset = node.isKeystone ? 116 : node.isWormhole ? 124 : 88
      const metrics = ctx.measureText(label)
      const padX = fontSizeWorld * 0.42
      const padY = fontSizeWorld * 0.22
      const boxW = metrics.width + padX * 2
      const boxH = fontSizeWorld + padY * 2

      ctx.fillStyle = 'rgba(9, 11, 15, 0.86)'
      ctx.fillRect(node.x - boxW / 2, node.y + yOffset - padY * 0.5, boxW, boxH)
      ctx.strokeStyle = node.isVariant ? 'rgba(82, 214, 244, 0.72)' : 'rgba(197, 164, 109, 0.55)'
      ctx.lineWidth = Math.max(4, 0.8 / scale)
      ctx.strokeRect(node.x - boxW / 2, node.y + yOffset - padY * 0.5, boxW, boxH)

      ctx.fillStyle = node.isKeystone ? '#ffe496' : (variantShort ? '#9cecff' : '#f4e8cd')
      ctx.fillText(label, node.x, node.y + yOffset)
    }
    ctx.restore()
  }

  ctx.restore()
}
