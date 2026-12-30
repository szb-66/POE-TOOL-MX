/**
 * 仓库资产页物品名称点击复制工具（纯逻辑，支持依赖注入以便单元测试）。
 */

export function resolveDisplayedItemName(target) {
  if (typeof target === 'string') return target.trim()
  if (!target || typeof target !== 'object') return ''
  return String(target.zhName || target.name || '').trim()
}

export function hasActiveTextSelection(win = globalThis.window) {
  try {
    const selected = win?.getSelection?.()?.toString?.()
    return typeof selected === 'string' && selected.trim().length > 0
  } catch {
    return false
  }
}

/**
 * 复制当前显示的物品名称；若用户正在划选文本则不误触发。
 */
export async function copyStashItemName(target, options = {}) {
  const {
    writeText,
    onSuccess,
    onError,
    win = globalThis.window,
    ignoreSelection = false
  } = options

  if (!ignoreSelection && hasActiveTextSelection(win)) {
    return { copied: false, reason: 'selection', text: '' }
  }

  const text = resolveDisplayedItemName(target)
  if (!text) {
    return { copied: false, reason: 'empty', text: '' }
  }

  if (typeof writeText !== 'function') {
    onError?.('复制到剪贴板失败')
    return { copied: false, reason: 'unavailable', text }
  }

  try {
    const result = await writeText(text)
    if (result && result.success === false) {
      onError?.(result.error || '复制到剪贴板失败')
      return { copied: false, reason: 'error', text }
    }
    onSuccess?.(`已复制：${text}`, text)
    return { copied: true, reason: 'ok', text }
  } catch {
    onError?.('复制到剪贴板失败')
    return { copied: false, reason: 'error', text }
  }
}
