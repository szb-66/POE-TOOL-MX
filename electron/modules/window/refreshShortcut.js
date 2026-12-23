/**
 * Purpose: 无菜单栏时的刷新快捷键判定与动作分发（禁用 F5 页面刷新，保留 Ctrl/Cmd+R 与 Ctrl/Cmd+Shift+R）
 * Inputs: before-input-event 的 input 对象
 * Outputs: 'reload' | 'force-reload' | null
 * Preconditions: 无（纯函数）
 * Edge cases: F5（含修饰键组合）始终返回 null 以避免刷新页面并透传给渲染层快捷键录制；按键抬起时返回 null
 * Errors: 无
 */

export function getReloadAction(input) {
  if (!input || input.type !== 'keyDown') return null
  const key = String(input.key || '').toLowerCase()
  if ((input.control || input.meta) && key === 'r') {
    return input.shift ? 'force-reload' : 'reload'
  }
  return null
}

export function dispatchReloadAction(action, { reload, requestForceRefresh }) {
  if (action === 'force-reload') {
    void requestForceRefresh()
    return true
  }
  if (action === 'reload') {
    reload()
    return true
  }
  return false
}
