/**
 * Purpose: 注册渲染进程轻量运行期报错上报 IPC（telemetry:report-runtime-error）。
 * Inputs: errorDiagnostics (ErrorDiagnosticsReporter) 与 ipcMain 实例。
 * Outputs: 双服放行的只写异步上报通道，始终静默返回 { success: true }，绝不阻断渲染进程。
 */

export const TELEMETRY_REPORT_RUNTIME_ERROR_CHANNEL = 'telemetry:report-runtime-error'

export function registerTelemetryHandlers(errorDiagnostics, { ipcMain } = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') return
  ipcMain.handle(TELEMETRY_REPORT_RUNTIME_ERROR_CHANNEL, async (_event, payload = {}) => {
    try {
      if (!payload || typeof payload !== 'object') return { success: true, queued: false }
      const result = await errorDiagnostics?.recordRuntimeError?.({
        moduleKey: payload.moduleKey,
        errorCode: payload.errorCode,
        message: payload.message,
        stage: payload.stage
      })
      return { success: true, ...(result && typeof result === 'object' ? { queued: Boolean(result.queued) } : {}) }
    } catch {
      return { success: true, queued: false }
    }
  })
}
