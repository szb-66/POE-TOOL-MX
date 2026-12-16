/**
 * 提权被安全软件拦截提示弹窗的纯数据规范化与展示模型。
 */

export const ELEVATION_BLOCKED_DIALOG_TITLE = '管理员权限请求被安全软件拦截'

export function normalizeElevationBlockedPayload(payload = {}) {
  const rawNames = Array.isArray(payload?.detectedAvNames) ? payload.detectedAvNames : []
  const seen = new Set()
  const detectedAvNames = []
  for (const item of rawNames) {
    const name = String(item || '').trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    detectedAvNames.push(name)
  }

  return {
    reason: String(payload?.reason || 'AV_BLOCKED').trim() || 'AV_BLOCKED',
    detectedAvNames,
    appDirectory: String(payload?.appDirectory || '').trim(),
    missingPath: String(payload?.missingPath || '').trim(),
    message: String(payload?.message || '').trim()
  }
}

export function formatDetectedAvSummary(detectedAvNames = []) {
  const names = Array.isArray(detectedAvNames)
    ? detectedAvNames.map(item => String(item || '').trim()).filter(Boolean)
    : []
  return names.join('、')
}

export async function copyAppDirectoryPath(appDirectory, writeClipboardText) {
  const target = String(appDirectory || '').trim()
  if (!target) return { success: false, error: '当前未获取到流放助手目录路径' }
  if (typeof writeClipboardText !== 'function') {
    return { success: false, error: '当前环境不支持剪贴板写入' }
  }
  try {
    const result = await writeClipboardText(target)
    if (result && result.success === false) {
      return { success: false, error: result.error || '复制目录路径失败' }
    }
    return { success: true, text: target }
  } catch (error) {
    return { success: false, error: error?.message || '复制目录路径失败' }
  }
}
