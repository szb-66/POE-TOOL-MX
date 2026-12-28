/**
 * Purpose: 零依赖的 HUD 相对客户区归一化锚点元数据常量与校验函数，
 * 供 shared/poeHudGeometry.js 与 shared/inventorySettings.js 共同复用，避免循环依赖。
 */

export const POE_HUD_REFERENCE_HEIGHT = 1080
export const MIN_GAME_CLIENT_WIDTH = 640
export const MIN_GAME_CLIENT_HEIGHT = 360
export const HUD_RELATIVE_ANCHORS = Object.freeze(['left', 'right', 'center'])

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : Number.NaN
}

function round4(value) {
  return Math.round(Number(value) * 10000) / 10000
}

/**
 * 校验并规范化相对游戏客户区的 HUD 归一化锚点元数据；非法时返回 null。
 */
export function normalizeHudRelativeMeta(raw, { requireSize = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const anchor = String(raw.anchor || '').trim()
  if (!HUD_RELATIVE_ANCHORS.includes(anchor)) return null
  const normX = finite(raw.normX)
  const normY = finite(raw.normY)
  const baseClientHeight = Math.round(finite(raw.baseClientHeight))
  const baseClientWidth = Math.round(finite(raw.baseClientWidth))
  if (![normX, normY, baseClientHeight, baseClientWidth].every(Number.isFinite)) return null
  if (baseClientHeight < MIN_GAME_CLIENT_HEIGHT || baseClientWidth < MIN_GAME_CLIENT_WIDTH) return null
  if (normY < -200 || normY > 1400 || Math.abs(normX) > 4000) return null

  const hasSize = raw.normWidth !== undefined || raw.normHeight !== undefined
  if (requireSize || hasSize) {
    const normWidth = finite(raw.normWidth)
    const normHeight = finite(raw.normHeight)
    if (!Number.isFinite(normWidth) || !Number.isFinite(normHeight) || normWidth <= 0 || normHeight <= 0) return null
    if (normWidth > 4000 || normHeight > 1400) return null
    return {
      anchor,
      normX: round4(normX),
      normY: round4(normY),
      normWidth: round4(normWidth),
      normHeight: round4(normHeight),
      baseClientHeight,
      baseClientWidth
    }
  }

  return {
    anchor,
    normX: round4(normX),
    normY: round4(normY),
    baseClientHeight,
    baseClientWidth
  }
}
