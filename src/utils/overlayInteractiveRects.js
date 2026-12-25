/**
 * 收集透明无框浮窗内当前可见交互元素的窗口相对命中矩形，用于主进程将非按钮透明缝隙穿透给游戏。
 */
export function collectVisibleInteractiveRects(root, selector = '.drag-handle, button', pad = 2) {
  if (!root?.querySelectorAll) return []
  const rects = []
  const win = typeof window !== 'undefined' ? window : null
  for (const el of root.querySelectorAll(selector)) {
    if (!el?.getBoundingClientRect) continue
    if (win?.getComputedStyle) {
      const style = win.getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') continue
    }
    const rect = el.getBoundingClientRect()
    if (!(rect.width > 0 && rect.height > 0)) continue
    rects.push({
      x: Math.max(0, Math.floor(rect.left - pad)),
      y: Math.max(0, Math.floor(rect.top - pad)),
      width: Math.ceil(rect.width + pad * 2),
      height: Math.ceil(rect.height + pad * 2)
    })
  }
  return rects
}

export function serializeInteractiveRects(rects = []) {
  return rects.map(r => `${r.x},${r.y},${r.width},${r.height}`).join('|')
}
