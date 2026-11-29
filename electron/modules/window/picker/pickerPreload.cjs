/**
 * 文件职责：屏幕取点/框选窗口的最小隔离 preload，仅暴露上下文读取与提交/取消回调。
 * 主要入口：window.screenPickerAPI（initialContext / getContext / submitPoint / submitRegion / cancel）
 * 关键依赖：Electron contextBridge、ipcRenderer 及主进程注入的 --screen-picker-context 命令行参数。
 */
const { contextBridge, ipcRenderer } = require('electron')

const CONTEXT_ARG_PREFIX = '--screen-picker-context='

// Purpose: 从窗口启动参数解析初始展示上下文，避免首帧额外 IPC 往返。
function readInitialContext() {
  const arg = process.argv.find((value) => typeof value === 'string' && value.startsWith(CONTEXT_ARG_PREFIX))
  if (!arg) return null
  try {
    const raw = Buffer.from(arg.slice(CONTEXT_ARG_PREFIX.length), 'base64url').toString('utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

const initialContext = readInitialContext()

contextBridge.exposeInMainWorld('screenPickerAPI', {
  initialContext,
  getContext: () => ipcRenderer.invoke('screen-picker-context'),
  submitPoint: (point) => ipcRenderer.send('coordinate-picker-select', point),
  submitRegion: (rectangle) => ipcRenderer.invoke('screen-picker-region-select', rectangle),
  cancel: () => ipcRenderer.send('coordinate-picker-cancel')
})
