/**
 * Purpose: 基于《流放之路 1》固定 HUD 相对窗口客户区物理高度等比锚定缩放的几何规律，
 * 提供跨宽高比（16:9 / 16:10 / 21:9 超宽屏）与高分屏（1080p / 2K / 4K）的纯函数坐标/区域推算。
 *
 * 几何基准（1920×1080 物理像素客户区，缩放因子 s = clientHeight / 1080）：
 * - 右侧原生 12×5 背包面板右锚定：距右缘 18·s，宽 630·s，高 262.5·s，顶缘 588·s（单格 52.5×52.5·s，天然避开国服左侧扩展小包与上方装备栏）
 * - 左侧仓库网格左锚定：距左缘 16·s，宽 636·s，高 636·s（单格 53×53·s）；普通仓库顶缘 131.5·s，文件夹内仓库顶缘 158·s
 * - 顶部面板标题文字：左侧仓库标题牌 x=[235·s, 425·s] y=[54·s, 84·s]；右侧背包标题牌 x=[right-425·s, right-235·s] y=[54·s, 84·s]（避开上方 y<50·s 装饰徽章与下方页签/装备栏）
 * - 底部左右血蓝球：左锚定生命球 / 右锚定魔力球，约 58% 液面高度偏内侧稳定纯色采样点（x 距边缘 114·s，y 距底缘 118·s）
 * - 角色传送门点击点：客户区水平居中、垂直 45% 位置
 */

import { validateInventoryGridRegion } from './inventorySettings.js'
import {
  HUD_RELATIVE_ANCHORS,
  MIN_GAME_CLIENT_HEIGHT,
  MIN_GAME_CLIENT_WIDTH,
  POE_HUD_REFERENCE_HEIGHT,
  normalizeHudRelativeMeta
} from './hudRelativeMeta.js'

export {
  HUD_RELATIVE_ANCHORS,
  MIN_GAME_CLIENT_HEIGHT,
  MIN_GAME_CLIENT_WIDTH,
  POE_HUD_REFERENCE_HEIGHT,
  normalizeHudRelativeMeta
}
export const POE_HUD_SIDE_PANEL_ANCHOR_BAND = 680
export const POE_HUD_NATIVE_INVENTORY_GRID = Object.freeze({
  rightMargin: 18,
  top: 588,
  width: 630,
  height: 262.5
})

// 左侧仓库 12×12 网格左锚定 HUD 基准几何（1920×1080 等效像素，随 clientHeight / 1080 等比缩放）：
// - 4K 窗口化实机全屏原图（3840×2037 客户区）逐像素标定：单格 53×53·s，12×12 外框 636×636·s，左缘 16·s，普通仓库顶缘 131.5·s
// - 文件夹内仓库多一排子页签，目前保留 folderTop=158·s（待实机文件夹内仓库全屏截图后二次标定）
export const POE_HUD_STASH_GRID = Object.freeze({
  left: 16,
  rootTop: 131.5,
  folderTop: 158,
  size: 636
})

// 1080p 基准下的悬浮控制按钮组参考锚点（按游戏客户区高度 s = height / 1080 等比缩放）：
// - 左侧仓库底部工具条：左缘对齐仓库面板左侧（12·s），顶缘紧贴文件夹仓库网格底缘（790·s）下方横条处（796·s），底缘位于搜索框（~890·s）上方
// - 右侧背包自动入库按钮：按钮本体左缘对齐右侧道具/背包面板左内缘与金币条左缘（right - 648·s），底缘紧贴金币栏顶缘（544·s）上方、位于药水栏左侧空白区
export const POE_HUD_STASH_CONTROL_LEFT = 12
export const POE_HUD_STASH_CONTROL_TOP = 796
export const POE_HUD_INVENTORY_PANEL_LEFT_FROM_RIGHT = 648
export const POE_HUD_INVENTORY_GOLD_TOP = 544

// 猎魔笔记（已捕获魔物页签）左锚定 HUD 基准几何（1920×1080 等效像素，随 clientHeight / 1080 等比缩放）
export const POE_HUD_BESTIARY_BOOKMARK = Object.freeze({
  left: 592,
  top: 639,
  right: 637,
  bottom: 699,
  searchMargin: 16,
  templateReferenceHeight: 2036
})
export const POE_HUD_INVENTORY_CREST = Object.freeze({
  leftFromRight: 368,
  rightFromRight: 292,
  top: 6,
  bottom: 50,
  searchMargin: 14,
  templateReferenceHeight: 2036
})
export const POE_HUD_BESTIARY_OVERLAY_BOX = Object.freeze({
  left: 468,
  top: 881,
  right: 645,
  bottom: 936,
  centerX: 556.5,
  centerY: 908.5
})
export const POE_HUD_BESTIARY_FIRST_CARD = Object.freeze({
  left: 52,
  top: 211,
  right: 226,
  bottom: 401,
  centerX: 139,
  centerY: 306
})

// 浮士德商人面板左锚定 HUD 基准几何（1920×1080 等效像素，随 clientHeight / 1080 等比缩放）
// - 顶栏双无文字图形锚点：左上角橙色 (i) 帮助图标 + 右上角羽毛笔交易日志图标，与普通「仓库」面板零撞脸且跨国服/国际服语言通用
// - 悬浮按钮默认位：12×12 商人网格底边（~803·s）与底部搜索栏（~876·s）之间的右半空位正中心
export const POE_HUD_FAUSTUS_INFO_ICON = Object.freeze({
  left: 21,
  top: 55,
  right: 58,
  bottom: 92,
  searchMargin: 16,
  templateReferenceHeight: 1060
})
export const POE_HUD_FAUSTUS_LOG_ICON = Object.freeze({
  left: 631,
  top: 8,
  right: 659,
  bottom: 43,
  searchMargin: 16,
  templateReferenceHeight: 1060
})
export const POE_HUD_FAUSTUS_OVERLAY_BOX = Object.freeze({
  left: 475,
  top: 812,
  right: 652,
  bottom: 866,
  centerX: 563.5,
  centerY: 839
})
export const POE_HUD_FAUSTUS_GRID = Object.freeze({
  left: 16,
  top: 171,
  size: 632
})

// 底部 5 槽药剂栏进度条左锚定 HUD 基准几何（1920×1080 等效像素，随 clientHeight / 1080 等比缩放）：
// - 国服（cn）生命球右侧多出一列功能菜单/快捷按钮，药剂栏相对国际服右移 ~58·s（实测 58.36·s）
// - 以药剂底部 5 个完整黑色进度槽的纯客户区物理像素实测标定：
//   单槽宽 ~31.7·s、槽节距 ~46.3·s、5 槽总跨度 217·s，slotStart = i * 0.2135，slotWidth = 0.146（4*0.2135 + 0.146 = 1.000）
// - 单槽采样区取左半段 [8%, 56%] 安全核心区，避开左侧石柱并在黄条缩至最左端尽头前持续命中
export const POE_HUD_FLASK_SLOT_COUNT = 5
export const POE_HUD_FLASK_BAR_WIDTH = 217
export const POE_HUD_FLASK_SLOT_START_RATIOS = Object.freeze([0, 0.2135, 0.427, 0.6405, 0.854])
export const POE_HUD_FLASK_SLOT_WIDTH_RATIO = 0.146
export const POE_HUD_FLASK_CORE_X_RANGE = Object.freeze([0.08, 0.56])
export const POE_HUD_FLASK_BAR_DEFAULTS = Object.freeze({
  cn: Object.freeze({
    barLeft: 313,
    barWidth: POE_HUD_FLASK_BAR_WIDTH,
    barTopFromBottom: 10,
    barBottomFromBottom: 3.5,
    frameTopFromBottom: 108,
    frameBottomFromBottom: 3.5
  }),
  international: Object.freeze({
    barLeft: 255,
    barWidth: POE_HUD_FLASK_BAR_WIDTH,
    barTopFromBottom: 10,
    barBottomFromBottom: 3.5,
    frameTopFromBottom: 108,
    frameBottomFromBottom: 3.5
  })
})

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : Number.NaN
}

/**
 * 规范化游戏客户区物理矩形，同时兼容 { left, top, right, bottom } 与 { x, y, width, height }。
 */
export function normalizeGameClientRect(rect) {
  if (!rect || typeof rect !== 'object') return null
  const left = finite(rect.left ?? rect.x)
  const top = finite(rect.top ?? rect.y)
  const right = rect.right !== undefined ? finite(rect.right) : left + finite(rect.width)
  const bottom = rect.bottom !== undefined ? finite(rect.bottom) : top + finite(rect.height)
  if (![left, top, right, bottom].every(Number.isFinite)) return null
  const width = Math.round(right - left)
  const height = Math.round(bottom - top)
  if (width < MIN_GAME_CLIENT_WIDTH || height < MIN_GAME_CLIENT_HEIGHT) return null
  const normLeft = Math.round(left)
  const normTop = Math.round(top)
  return {
    left: normLeft,
    top: normTop,
    right: normLeft + width,
    bottom: normTop + height,
    width,
    height
  }
}

function clampRegionToClient(region, client) {
  const left = Math.max(client.left, Math.min(client.right - 1, Math.round(region.left)))
  const top = Math.max(client.top, Math.min(client.bottom - 1, Math.round(region.top)))
  const right = Math.max(left + 1, Math.min(client.right, Math.round(region.right)))
  const bottom = Math.max(top + 1, Math.min(client.bottom, Math.round(region.bottom)))
  return { left, top, right, bottom }
}

/**
 * 推算右侧原生 12×5（60 格）背包网格外框、首格中心与单格尺寸。
 * 必定经过 validateInventoryGridRegion 比例校验，天然避开国服左侧扩展小背包与上方装备栏。
 */
export function estimateNativeInventoryGrid(clientRect) {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return null
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const gridWidth = POE_HUD_NATIVE_INVENTORY_GRID.width * scale
  const gridHeight = POE_HUD_NATIVE_INVENTORY_GRID.height * scale
  const rightMargin = POE_HUD_NATIVE_INVENTORY_GRID.rightMargin * scale
  const topOffset = POE_HUD_NATIVE_INVENTORY_GRID.top * scale

  const rawRegion = clampRegionToClient({
    left: client.right - rightMargin - gridWidth,
    top: client.top + topOffset,
    right: client.right - rightMargin,
    bottom: client.top + topOffset + gridHeight
  }, client)

  const validation = validateInventoryGridRegion(rawRegion)
  if (!validation.valid || !validation.grid) return null
  const relative = {
    anchor: 'right',
    normX: POE_HUD_NATIVE_INVENTORY_GRID.rightMargin,
    normY: POE_HUD_NATIVE_INVENTORY_GRID.top,
    normWidth: POE_HUD_NATIVE_INVENTORY_GRID.width,
    normHeight: POE_HUD_NATIVE_INVENTORY_GRID.height,
    baseClientHeight: client.height,
    baseClientWidth: client.width
  }
  return {
    ...validation.grid,
    region: {
      ...validation.grid.region,
      relative
    },
    ratio: validation.ratio,
    scale
  }
}

/**
 * 推算左侧仓库网格区域（12×12 外框）。
 * @param {object} clientRect - 游戏窗口客户区物理像素矩形
 * @param {'root'|'folder'} kind - 普通仓库页 ('root') 或文件夹内仓库页 ('folder')
 */
export function estimateStashGridRegion(clientRect, kind = 'root') {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return null
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const isFolder = kind === 'folder'
  const leftOffset = POE_HUD_STASH_GRID.left * scale
  const topOffset = (isFolder ? POE_HUD_STASH_GRID.folderTop : POE_HUD_STASH_GRID.rootTop) * scale
  const size = POE_HUD_STASH_GRID.size * scale

  const region = clampRegionToClient({
    left: client.left + leftOffset,
    top: client.top + topOffset,
    right: client.left + leftOffset + size,
    bottom: client.top + topOffset + size
  }, client)

  return {
    ...region,
    width: region.right - region.left,
    height: region.bottom - region.top,
    kind: isFolder ? 'folder' : 'root',
    scale
  }
}

/**
 * 推算左侧「仓库」与右侧「背包」顶部固定标题文字区域（用于一键标题模板截取）。
 */
export function estimatePanelTitleRegions(clientRect) {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return null
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const titleTop = client.top + 54 * scale
  const titleBottom = client.top + 84 * scale

  const stashTitle = clampRegionToClient({
    left: client.left + 235 * scale,
    top: titleTop,
    right: client.left + 425 * scale,
    bottom: titleBottom
  }, client)

  const inventoryTitle = clampRegionToClient({
    left: client.right - 425 * scale,
    top: titleTop,
    right: client.right - 235 * scale,
    bottom: titleBottom
  }, client)

  return {
    stashTitle,
    inventoryTitle,
    scale
  }
}

/**
 * 推算左下生命球、右下魔力球约 58% 液面高度偏内侧稳定纯色采样点。
 */
export function estimateOrbSamplePoints(clientRect) {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return null
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const edgeOffsetX = 114 * scale
  const bottomOffsetY = 118 * scale
  const clampPoint = (x, y) => ({
    x: Math.max(client.left, Math.min(client.right - 1, Math.round(x))),
    y: Math.max(client.top, Math.min(client.bottom - 1, Math.round(y)))
  })

  return {
    health: clampPoint(client.left + edgeOffsetX, client.bottom - bottomOffsetY),
    mana: clampPoint(client.right - edgeOffsetX, client.bottom - bottomOffsetY),
    scale
  }
}

/**
 * 推算角色中心传送门点击坐标（水平居中，垂直 45% 位置）。
 */
export function estimatePortalClickPoint(clientRect) {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return null
  return {
    x: Math.round(client.left + client.width / 2),
    y: Math.round(client.top + client.height * 0.45)
  }
}

/**
 * 推算猎魔笔记右侧底部橙色兽骨书签（已捕获魔物页签）的推荐识别区域。
 * 左侧面板左锚定，按客户区高度等比缩放，兼容 16:9 / 16:10 / 21:9 超宽屏与 1080p / 2K / 4K。
 */
export function estimateBestiaryBookmarkRegion(clientRect, { withSearchMargin = false } = {}) {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return null
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const margin = withSearchMargin ? POE_HUD_BESTIARY_BOOKMARK.searchMargin * scale : 0
  const region = clampRegionToClient({
    left: client.left + POE_HUD_BESTIARY_BOOKMARK.left * scale - margin,
    top: client.top + POE_HUD_BESTIARY_BOOKMARK.top * scale - margin,
    right: client.left + POE_HUD_BESTIARY_BOOKMARK.right * scale + margin,
    bottom: client.top + POE_HUD_BESTIARY_BOOKMARK.bottom * scale + margin
  }, client)
  return {
    ...region,
    width: region.right - region.left,
    height: region.bottom - region.top,
    scale
  }
}

/**
 * 推算魔物园悬浮按钮默认停靠区域（猎魔笔记底部右半下方空位）。
 */
export function estimateBestiaryOverlayAnchor(clientRect) {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return null
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const region = clampRegionToClient({
    left: client.left + POE_HUD_BESTIARY_OVERLAY_BOX.left * scale,
    top: client.top + POE_HUD_BESTIARY_OVERLAY_BOX.top * scale,
    right: client.left + POE_HUD_BESTIARY_OVERLAY_BOX.right * scale,
    bottom: client.top + POE_HUD_BESTIARY_OVERLAY_BOX.bottom * scale
  }, client)
  return {
    ...region,
    width: region.right - region.left,
    height: region.bottom - region.top,
    centerX: Math.round(client.left + POE_HUD_BESTIARY_OVERLAY_BOX.centerX * scale),
    centerY: Math.round(client.top + POE_HUD_BESTIARY_OVERLAY_BOX.centerY * scale),
    scale
  }
}

/**
 * 推算猎魔笔记已捕获列表左上角第 1 张魔物卡片中心（默认执行坐标）。
 */
export function estimateBestiaryFirstCardPoint(clientRect) {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return null
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const region = clampRegionToClient({
    left: client.left + POE_HUD_BESTIARY_FIRST_CARD.left * scale,
    top: client.top + POE_HUD_BESTIARY_FIRST_CARD.top * scale,
    right: client.left + POE_HUD_BESTIARY_FIRST_CARD.right * scale,
    bottom: client.top + POE_HUD_BESTIARY_FIRST_CARD.bottom * scale
  }, client)
  const x = Math.max(client.left, Math.min(client.right - 1, Math.round(client.left + POE_HUD_BESTIARY_FIRST_CARD.centerX * scale)))
  const y = Math.max(client.top, Math.min(client.bottom - 1, Math.round(client.top + POE_HUD_BESTIARY_FIRST_CARD.centerY * scale)))
  return { x, y, region, scale }
}

/**
 * 推算浮士德商人面板左上角橙色 (i) 帮助图标的推荐识别区域。
 */
export function estimateFaustusInfoIconRegion(clientRect, { withSearchMargin = false } = {}) {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return null
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const margin = withSearchMargin ? POE_HUD_FAUSTUS_INFO_ICON.searchMargin * scale : 0
  const region = clampRegionToClient({
    left: client.left + POE_HUD_FAUSTUS_INFO_ICON.left * scale - margin,
    top: client.top + POE_HUD_FAUSTUS_INFO_ICON.top * scale - margin,
    right: client.left + POE_HUD_FAUSTUS_INFO_ICON.right * scale + margin,
    bottom: client.top + POE_HUD_FAUSTUS_INFO_ICON.bottom * scale + margin
  }, client)
  return {
    ...region,
    width: region.right - region.left,
    height: region.bottom - region.top,
    scale
  }
}

/**
 * 推算浮士德商人面板右上角羽毛笔交易日志图标的推荐识别区域。
 */
export function estimateFaustusLogIconRegion(clientRect, { withSearchMargin = false } = {}) {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return null
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const margin = withSearchMargin ? POE_HUD_FAUSTUS_LOG_ICON.searchMargin * scale : 0
  const region = clampRegionToClient({
    left: client.left + POE_HUD_FAUSTUS_LOG_ICON.left * scale - margin,
    top: client.top + POE_HUD_FAUSTUS_LOG_ICON.top * scale - margin,
    right: client.left + POE_HUD_FAUSTUS_LOG_ICON.right * scale + margin,
    bottom: client.top + POE_HUD_FAUSTUS_LOG_ICON.bottom * scale + margin
  }, client)
  return {
    ...region,
    width: region.right - region.left,
    height: region.bottom - region.top,
    scale
  }
}

/**
 * 推算浮士德批量改价悬浮按钮默认停靠区域（商人网格底边与底部搜索栏之间的右半空位）。
 */
export function estimateFaustusOverlayAnchor(clientRect) {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return null
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const region = clampRegionToClient({
    left: client.left + POE_HUD_FAUSTUS_OVERLAY_BOX.left * scale,
    top: client.top + POE_HUD_FAUSTUS_OVERLAY_BOX.top * scale,
    right: client.left + POE_HUD_FAUSTUS_OVERLAY_BOX.right * scale,
    bottom: client.top + POE_HUD_FAUSTUS_OVERLAY_BOX.bottom * scale
  }, client)
  return {
    ...region,
    width: region.right - region.left,
    height: region.bottom - region.top,
    centerX: Math.round(client.left + POE_HUD_FAUSTUS_OVERLAY_BOX.centerX * scale),
    centerY: Math.round(client.top + POE_HUD_FAUSTUS_OVERLAY_BOX.centerY * scale),
    scale
  }
}

function round2(value) {
  return Math.round(Number(value) * 100) / 100
}

function round4(value) {
  return Math.round(Number(value) * 10000) / 10000
}

function normalizeRegionInput(region) {
  if (!region || typeof region !== 'object') return null
  const rawLeft = finite(region.left ?? region.x)
  const rawTop = finite(region.top ?? region.y)
  const rawRight = region.right !== undefined ? finite(region.right) : rawLeft + finite(region.width)
  const rawBottom = region.bottom !== undefined ? finite(region.bottom) : rawTop + finite(region.height)
  if (![rawLeft, rawTop, rawRight, rawBottom].every(Number.isFinite)) return null
  const left = Math.round(rawLeft)
  const top = Math.round(rawTop)
  const right = Math.round(rawRight)
  const bottom = Math.round(rawBottom)
  if (right <= left || bottom <= top) return null
  return { left, top, right, bottom, width: right - left, height: bottom - top }
}

function inferHudAnchor(pointX, client, anchorHint = 'auto') {
  if (HUD_RELATIVE_ANCHORS.includes(anchorHint)) return anchorHint
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const distLeft = pointX - client.left
  const distRight = client.right - pointX
  if (distLeft / scale <= POE_HUD_SIDE_PANEL_ANCHOR_BAND && distLeft <= distRight) return 'left'
  if (distRight / scale <= POE_HUD_SIDE_PANEL_ANCHOR_BAND && distRight < distLeft) return 'right'
  return 'center'
}

/**
 * 将屏幕物理坐标点结合当前游戏客户区矩形，计算并附带保存跨分辨率/跨宽高比/可移动窗口的相对锚点元数据。
 * 保留原始物理 { x, y } 字段，无法获取有效客户区或点位在客户区外时自动退化为纯绝对坐标。
 */
export function captureHudRelativePoint(point, clientBounds, anchorHint = 'auto') {
  if (!point || typeof point !== 'object') return null
  const rawX = finite(point.x)
  const rawY = finite(point.y)
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return null
  const x = Math.round(rawX)
  const y = Math.round(rawY)
  const client = normalizeGameClientRect(clientBounds)
  if (!client) return { x, y }
  if (x < client.left - 1 || x > client.right + 1 || y < client.top - 1 || y > client.bottom + 1) {
    return { x, y }
  }
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const anchor = inferHudAnchor(x, client, anchorHint)
  let normX
  if (anchor === 'left') {
    normX = (x - client.left) / scale
  } else if (anchor === 'right') {
    normX = (client.right - x) / scale
  } else {
    normX = (x - (client.left + client.width / 2)) / scale
  }
  const normY = (y - client.top) / scale
  return {
    x,
    y,
    relative: {
      anchor,
      normX: round4(normX),
      normY: round4(normY),
      baseClientHeight: client.height,
      baseClientWidth: client.width
    }
  }
}

export function resolvePickAnchorHint(options = null) {
  const hint = typeof options === 'string'
    ? options.trim()
    : String(options?.anchorHint || '').trim()
  return HUD_RELATIVE_ANCHORS.includes(hint) ? hint : 'auto'
}

export function attachRelativeToPickedPoint(result, clientBounds, options = null) {
  if (!result || result.canceled || result.success === false) return result
  if (!clientBounds) return result
  const anchorHint = resolvePickAnchorHint(options)
  const captured = captureHudRelativePoint({ x: result.x, y: result.y }, clientBounds, anchorHint)
  if (captured?.relative) {
    return { ...result, relative: captured.relative }
  }
  return result
}

/**
 * 按当前实时游戏客户区矩形将保存的坐标点还原为当前物理屏幕坐标。
 * 若老配置无 relative 元数据或未提供有效客户区，无缝回退使用原有物理坐标。
 */
export function resolveHudRelativePoint(storedPoint, currentClientBounds) {
  if (!storedPoint || typeof storedPoint !== 'object') return null
  const rel = normalizeHudRelativeMeta(storedPoint.relative)
  const client = normalizeGameClientRect(currentClientBounds)
  if (rel && client) {
    const scale = client.height / POE_HUD_REFERENCE_HEIGHT
    let rawX
    if (rel.anchor === 'left') {
      rawX = client.left + rel.normX * scale
    } else if (rel.anchor === 'right') {
      rawX = client.right - rel.normX * scale
    } else {
      rawX = client.left + client.width / 2 + rel.normX * scale
    }
    const rawY = client.top + rel.normY * scale
    return {
      x: Math.max(client.left, Math.min(client.right - 1, Math.round(rawX))),
      y: Math.max(client.top, Math.min(client.bottom - 1, Math.round(rawY))),
      source: 'relative',
      anchor: rel.anchor
    }
  }
  const rawX = finite(storedPoint.x)
  const rawY = finite(storedPoint.y)
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return null
  return {
    x: Math.round(rawX),
    y: Math.round(rawY),
    source: 'absolute'
  }
}

/**
 * 将屏幕物理矩形区域结合当前游戏客户区矩形，计算并附带相对锚点元数据。
 * 兼容 { left, top, right, bottom } 与 { x, y, width, height } 输入。
 */
export function captureHudRelativeRegion(region, clientBounds, anchorHint = 'auto') {
  const rect = normalizeRegionInput(region)
  if (!rect) return null
  const base = { ...rect, x: rect.left, y: rect.top }
  const client = normalizeGameClientRect(clientBounds)
  if (!client) return base
  const cx = (rect.left + rect.right) / 2
  const cy = (rect.top + rect.bottom) / 2
  if (cx < client.left || cx > client.right || cy < client.top || cy > client.bottom) {
    return base
  }
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const anchor = inferHudAnchor(cx, client, anchorHint)
  let normX
  if (anchor === 'left') {
    normX = (rect.left - client.left) / scale
  } else if (anchor === 'right') {
    normX = (client.right - rect.right) / scale
  } else {
    normX = (cx - (client.left + client.width / 2)) / scale
  }
  const normY = (rect.top - client.top) / scale
  const normWidth = rect.width / scale
  const normHeight = rect.height / scale
  return {
    ...base,
    relative: {
      anchor,
      normX: round4(normX),
      normY: round4(normY),
      normWidth: round4(normWidth),
      normHeight: round4(normHeight),
      baseClientHeight: client.height,
      baseClientWidth: client.width
    }
  }
}

/**
 * 按当前实时游戏客户区矩形将保存的区域还原为当前物理屏幕矩形。
 * 若老配置无 relative 元数据或未提供有效客户区，无缝回退使用原有物理坐标。
 */
export function resolveHudRelativeRegion(storedRegion, currentClientBounds) {
  if (!storedRegion || typeof storedRegion !== 'object') return null
  const rel = normalizeHudRelativeMeta(storedRegion.relative, { requireSize: true })
  const client = normalizeGameClientRect(currentClientBounds)
  if (rel && client) {
    const scale = client.height / POE_HUD_REFERENCE_HEIGHT
    const width = rel.normWidth * scale
    const height = rel.normHeight * scale
    let left
    let right
    if (rel.anchor === 'left') {
      left = client.left + rel.normX * scale
      right = left + width
    } else if (rel.anchor === 'right') {
      right = client.right - rel.normX * scale
      left = right - width
    } else {
      const centerX = client.left + client.width / 2 + rel.normX * scale
      left = centerX - width / 2
      right = centerX + width / 2
    }
    const top = client.top + rel.normY * scale
    const bottom = top + height
    const clamped = clampRegionToClient({ left, top, right, bottom }, client)
    return {
      ...clamped,
      x: clamped.left,
      y: clamped.top,
      width: clamped.right - clamped.left,
      height: clamped.bottom - clamped.top,
      source: 'relative',
      anchor: rel.anchor
    }
  }
  const rect = normalizeRegionInput(storedRegion)
  if (!rect) return null
  return {
    ...rect,
    x: rect.left,
    y: rect.top,
    source: 'absolute'
  }
}

/**
 * 推算浮士德商人面板左侧 12×12 市集网格区域（复用左侧仓库 632×632·s 网格比例并对齐商人页签高度）。
 * 返回物理像素区域并附带无累积误差的左锚定 relative 元数据。
 */
export function estimateFaustusGridRegion(clientRect) {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return null
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const leftOffset = POE_HUD_FAUSTUS_GRID.left * scale
  const topOffset = POE_HUD_FAUSTUS_GRID.top * scale
  const size = POE_HUD_FAUSTUS_GRID.size * scale
  const region = clampRegionToClient({
    left: client.left + leftOffset,
    top: client.top + topOffset,
    right: client.left + leftOffset + size,
    bottom: client.top + topOffset + size
  }, client)
  return {
    ...region,
    x: region.left,
    y: region.top,
    width: region.right - region.left,
    height: region.bottom - region.top,
    scale,
    relative: {
      anchor: 'left',
      normX: POE_HUD_FAUSTUS_GRID.left,
      normY: POE_HUD_FAUSTUS_GRID.top,
      normWidth: POE_HUD_FAUSTUS_GRID.size,
      normHeight: POE_HUD_FAUSTUS_GRID.size,
      baseClientHeight: client.height,
      baseClientWidth: client.width
    }
  }
}

/**
 * 规范化自动喝药药剂栏 1080p 归一化校准参数；未配置或非法时返回 null（回退区服默认几何）。
 */
export function normalizeFlaskBarCalibration(raw) {
  if (!raw || typeof raw !== 'object') return null
  const barLeft = finite(raw.barLeft)
  const barWidth = finite(raw.barWidth)
  const barTopFromBottom = finite(raw.barTopFromBottom)
  const barBottomFromBottom = finite(raw.barBottomFromBottom)
  if (![barLeft, barWidth, barTopFromBottom, barBottomFromBottom].every(Number.isFinite)) return null
  if (barLeft < 40 || barLeft > 1200) return null
  if (barWidth < 150 || barWidth > 320) return null
  if (barBottomFromBottom < 0 || barBottomFromBottom > 220) return null
  const barHeight = barTopFromBottom - barBottomFromBottom
  if (barHeight < 3 || barHeight > 45 || barTopFromBottom > 260) return null
  return {
    barLeft: round2(barLeft),
    barWidth: round2(barWidth),
    barTopFromBottom: round2(barTopFromBottom),
    barBottomFromBottom: round2(barBottomFromBottom)
  }
}

/**
 * 推算《流放之路 1》底部 5 槽药剂栏进度条带、单槽采样区、视觉外框与单次截取窄条 ROI。
 * 支持按区服（cn / international）零配置默认定位，或叠加与分辨率无关的归一化自定义校准。
 */
export function estimateFlaskBarGeometry(clientRect, { serverId = 'cn', calibration = null } = {}) {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return null
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const serverKey = serverId === 'international' ? 'international' : 'cn'
  const defaults = POE_HUD_FLASK_BAR_DEFAULTS[serverKey]
  const custom = normalizeFlaskBarCalibration(calibration)
  const active = custom || defaults

  const barRegion = clampRegionToClient({
    left: client.left + active.barLeft * scale,
    top: client.bottom - active.barTopFromBottom * scale,
    right: client.left + (active.barLeft + active.barWidth) * scale,
    bottom: client.bottom - active.barBottomFromBottom * scale
  }, client)

  const frameHeightPx = Math.max(48, Math.round((defaults.frameTopFromBottom - defaults.frameBottomFromBottom) * scale))
  const frameBottomPx = Math.min(client.bottom, Math.round(barRegion.bottom + Math.max(1, scale)))
  const frameRegion = clampRegionToClient({
    left: barRegion.left - Math.round(6 * scale),
    top: frameBottomPx - frameHeightPx,
    right: barRegion.right + Math.round(6 * scale),
    bottom: frameBottomPx
  }, client)

  const refBandHeightPx = Math.max(12, Math.round(22 * scale))
  const refGapPx = Math.max(2, Math.round(3 * scale))
  const captureRegion = clampRegionToClient({
    left: barRegion.left,
    top: barRegion.top - refBandHeightPx,
    right: barRegion.right,
    bottom: Math.min(client.bottom, barRegion.bottom + Math.max(3, Math.round(5 * scale)))
  }, client)

  const hudRefRegion = clampRegionToClient({
    left: captureRegion.left,
    top: captureRegion.top,
    right: captureRegion.right,
    bottom: Math.max(captureRegion.top + 4, barRegion.top - refGapPx)
  }, client)

  const barW = Math.max(1, barRegion.right - barRegion.left)
  const [coreStartRatio, coreEndRatio] = POE_HUD_FLASK_CORE_X_RANGE
  const slots = POE_HUD_FLASK_SLOT_START_RATIOS.map((startRatio, index) => {
    const slotLeft = barRegion.left + barW * startRatio
    const slotRight = barRegion.left + barW * (startRatio + POE_HUD_FLASK_SLOT_WIDTH_RATIO)
    const slotRegion = clampRegionToClient({
      left: slotLeft,
      top: barRegion.top,
      right: slotRight,
      bottom: barRegion.bottom
    }, client)
    const slotW = Math.max(1, slotRegion.right - slotRegion.left)
    const sampleRegion = clampRegionToClient({
      left: slotRegion.left + slotW * coreStartRatio,
      top: slotRegion.top,
      right: slotRegion.left + slotW * coreEndRatio,
      bottom: slotRegion.bottom
    }, client)
    return {
      index,
      slotRegion: {
        ...slotRegion,
        width: slotRegion.right - slotRegion.left,
        height: slotRegion.bottom - slotRegion.top
      },
      sampleRegion: {
        ...sampleRegion,
        width: sampleRegion.right - sampleRegion.left,
        height: sampleRegion.bottom - sampleRegion.top
      }
    }
  })

  return {
    source: custom ? 'custom' : 'default',
    serverId: serverKey,
    scale,
    normalized: {
      barLeft: active.barLeft,
      barWidth: active.barWidth,
      barTopFromBottom: active.barTopFromBottom,
      barBottomFromBottom: active.barBottomFromBottom
    },
    barRegion: {
      ...barRegion,
      width: barRegion.right - barRegion.left,
      height: barRegion.bottom - barRegion.top
    },
    frameRegion: {
      ...frameRegion,
      width: frameRegion.right - frameRegion.left,
      height: frameRegion.bottom - frameRegion.top
    },
    captureRegion: {
      ...captureRegion,
      width: captureRegion.right - captureRegion.left,
      height: captureRegion.bottom - captureRegion.top
    },
    hudRefRegion: {
      ...hudRefRegion,
      width: hudRefRegion.right - hudRefRegion.left,
      height: hudRefRegion.bottom - hudRefRegion.top
    },
    slots
  }
}

/**
 * 将用户框选的药剂栏外框或底部进度条带反算为相对 client.height / 1080 的归一化校准参数。
 */
export function calibrateFlaskBarFromPickedRegion(pickedRegion, clientRect) {
  const client = normalizeGameClientRect(clientRect)
  if (!client) return { valid: false, error: '游戏窗口尺寸无效，请确认游戏未最小化' }
  if (!pickedRegion || typeof pickedRegion !== 'object') {
    return { valid: false, error: '框选区域无效，请重新框选药剂栏' }
  }
  const left = finite(pickedRegion.left ?? pickedRegion.x)
  const top = finite(pickedRegion.top ?? pickedRegion.y)
  const right = pickedRegion.right !== undefined ? finite(pickedRegion.right) : left + finite(pickedRegion.width)
  const bottom = pickedRegion.bottom !== undefined ? finite(pickedRegion.bottom) : top + finite(pickedRegion.height)
  if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) {
    return { valid: false, error: '框选区域无效，请从左上角拖向右下角框选' }
  }
  const scale = client.height / POE_HUD_REFERENCE_HEIGHT
  const clamped = clampRegionToClient({ left, top, right, bottom }, client)
  const widthPx = clamped.right - clamped.left
  const heightPx = clamped.bottom - clamped.top
  const normWidth = widthPx / scale
  const normHeight = heightPx / scale

  if (normWidth < 150 || normWidth > 320) {
    return { valid: false, error: '框选宽度不符合 5 槽药剂栏比例，请仅框选 1~5 号药剂栏范围' }
  }
  if (heightPx < 3 || normHeight > 280) {
    return { valid: false, error: '框选高度异常，请框选 5 槽药剂栏外框或底部黄色进度条带' }
  }

  const rawBarLeft = (clamped.left - client.left) / scale
  const centerX = rawBarLeft + normWidth / 2
  const aspectRatio = heightPx / Math.max(1, widthPx)
  const mode = aspectRatio <= 0.16 ? 'bar' : 'frame'

  let barLeft = rawBarLeft
  let barWidth = normWidth
  // PoE 1 底部 5 槽纯黑色进度槽跨度恒为 ~217@1080p：
  // - frame 模式框选 5 槽药剂架外框时左右常带入外侧石柱（~12.8×2 @1080p，总宽 221~295），保持选区中心不变并居中收敛回标准 217 跨度；
  // - bar 模式若略宽带入部分石柱（222~280）同样居中收敛；精准框选（<=220/222）保持原值零回归。
  if (mode === 'frame' && normWidth > 220) {
    barWidth = POE_HUD_FLASK_BAR_WIDTH
    barLeft = centerX - barWidth / 2
  } else if (mode === 'bar' && normWidth > 222 && normWidth <= 280) {
    barWidth = POE_HUD_FLASK_BAR_WIDTH
    barLeft = centerX - barWidth / 2
  }

  let barBottomFromBottom
  let barTopFromBottom
  if (mode === 'bar') {
    const rawBottom = (client.bottom - clamped.bottom) / scale
    const rawTop = (client.bottom - clamped.top) / scale
    const rawHeight = rawTop - rawBottom
    if (rawHeight < 5) {
      const mid = (rawTop + rawBottom) / 2
      barBottomFromBottom = Math.max(0, mid - 3.25)
      barTopFromBottom = barBottomFromBottom + 6.5
    } else {
      barBottomFromBottom = Math.max(0, rawBottom)
      barTopFromBottom = Math.min(260, rawTop)
    }
  } else {
    const rawBottom = Math.max(0, (client.bottom - clamped.bottom) / scale)
    const defaultBarBottom = POE_HUD_FLASK_BAR_DEFAULTS.cn.barBottomFromBottom
    const defaultBarHeight = POE_HUD_FLASK_BAR_DEFAULTS.cn.barTopFromBottom - defaultBarBottom
    barBottomFromBottom = rawBottom <= 12 ? defaultBarBottom : rawBottom
    barTopFromBottom = barBottomFromBottom + defaultBarHeight
  }

  const calibration = normalizeFlaskBarCalibration({
    barLeft,
    barWidth,
    barTopFromBottom,
    barBottomFromBottom
  })
  if (!calibration) {
    return { valid: false, error: '框选位置超出药剂栏合理范围，请框选游戏左下角 1~5 号药剂栏' }
  }
  return { valid: true, mode, calibration }
}
