/**
 * Purpose: 统一管理校准画面预览舞台的宽高比锁定样式与已保存区域变更自动刷新判定，
 * 确保叠加网格层 1:1 紧贴实际截图渲染盒，且手动框选等更新后已展开预览即时同步刷新。
 */

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : Number.NaN
}

/**
 * 规范化区域物理矩形（兼容 { left, top, right, bottom }、{ x, y, width, height } 与嵌套 region）。
 */
export function normalizePreviewRegion(value) {
  if (!value || typeof value !== 'object') return null
  const r = value.region && typeof value.region === 'object' ? value.region : value
  const left = finite(r.left ?? r.x)
  const top = finite(r.top ?? r.y)
  const right = r.right !== undefined ? finite(r.right) : left + finite(r.width)
  const bottom = r.bottom !== undefined ? finite(r.bottom) : top + finite(r.height)
  if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) return null
  return {
    left: Math.round(left),
    top: Math.round(top),
    right: Math.round(right),
    bottom: Math.round(bottom)
  }
}

/**
 * 生成区域稳定签名，用于检测手动框选或自动定位是否更新了校准坐标。
 */
export function buildRegionSignature(value) {
  const rect = normalizePreviewRegion(value)
  return rect ? `${rect.left},${rect.top},${rect.right},${rect.bottom}` : ''
}

/**
 * 计算截图真实宽高比（优先取 captureRegion 物理宽高，缺失时回退 fallbackRatio）。
 */
export function computePreviewAspectRatio(captureRegion, fallbackRatio = 1) {
  const safeFallback = Number.isFinite(Number(fallbackRatio)) && Number(fallbackRatio) > 0
    ? Number(fallbackRatio)
    : 1
  const rect = normalizePreviewRegion(captureRegion)
  if (!rect) return safeFallback
  const width = rect.right - rect.left
  const height = rect.bottom - rect.top
  if (!(width > 0 && height > 0)) return safeFallback
  return Number((width / height).toFixed(6))
}

/**
 * 生成严格贴合图片自然宽高比的 .grid-preview-stage 内联样式。
 * 通过 width: min(100%, calc(maxHeight * ratio)) + aspect-ratio 彻底避免 object-fit: contain 留黑边导致网格横向拉伸错位。
 */
export function buildGridPreviewStageStyle(aspectRatio, maxHeightExpr = '36vh') {
  const ratio = Number.isFinite(Number(aspectRatio)) && Number(aspectRatio) > 0
    ? Number(aspectRatio)
    : 1
  const maxH = String(maxHeightExpr || '36vh').trim() || '36vh'
  return {
    aspectRatio: `${ratio}`,
    width: `min(100%, calc(${maxH} * ${ratio}))`
  }
}

/**
 * 当已校准区域变更时，判定当前已展开内联预览的动作：
 * - 'none': 预览未展开，无需动作
 * - 'clear': 校准已被清空，收起旧预览
 * - 'keep': 新区域与当前预览区域一致（例如刚通过一键定位确认保存），跳过重复抓图
 * - 'refresh': 新区域与当前预览区域不同（例如手动重新框选），立即重新抓图刷新预览
 */
export function shouldAutoRefreshSavedPreview({
  hasPreview = false,
  previewRegionSignature = '',
  nextRegionSignature = ''
} = {}) {
  if (!hasPreview) return 'none'
  const next = String(nextRegionSignature || '')
  if (!next) return 'clear'
  const current = String(previewRegionSignature || '')
  if (current && current === next) return 'keep'
  return 'refresh'
}
