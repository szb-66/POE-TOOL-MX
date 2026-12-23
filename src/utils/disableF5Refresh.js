/**
 * Purpose: 禁用渲染进程由 F5 触发的浏览器/框架默认页面刷新，同时保留捕获阶段的快捷键录制框正常录入 F5。
 * Inputs: target (EventTarget，默认 window)
 * Outputs: isF5KeyEvent 判定函数与 installDisableF5RefreshGuard 安装函数（返回清理函数）
 * Preconditions: 仅监听冒泡阶段 keydown，不调用 stopPropagation
 * Edge cases: 覆盖 F5、f5 以及带 Ctrl/Shift/Alt/Meta 修饰键的 F5 组合；target 缺失时返回空清理函数
 */

export function isF5KeyEvent(event) {
  if (!event) return false
  const key = String(event.key || '').toLowerCase()
  const code = String(event.code || '').toLowerCase()
  return key === 'f5' || code === 'f5'
}

export function installDisableF5RefreshGuard(target = typeof window !== 'undefined' ? window : null) {
  if (!target || typeof target.addEventListener !== 'function') {
    return () => {}
  }

  const handleKeydown = (event) => {
    if (!isF5KeyEvent(event)) return
    event.preventDefault?.()
  }

  // 在冒泡阶段兜底阻止默认刷新：KeyCaptureInput 在捕获阶段可先收到 F5 完成录入并 stopPropagation。
  target.addEventListener('keydown', handleKeydown, false)

  return () => {
    target.removeEventListener?.('keydown', handleKeydown, false)
  }
}
