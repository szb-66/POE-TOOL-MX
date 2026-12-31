/**
 * Purpose: Electron 主进程精简入口，负责协议预注册、单实例锁、服务引导与生命周期装配。
 * Inputs: Electron app 生命周期事件。
 * Outputs: 启动主窗口、服务容器、IPC 路由及退出清理钩子。
 */
import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  crashReporter,
  dialog,
  globalShortcut,
  nativeImage,
  powerMonitor,
  protocol,
  net,
  screen,
  shell,
  session,
  ipcMain
} from 'electron'
import { LOCAL_MEDIA_SCHEME_PRIVILEGE } from './modules/window/localMediaProtocol.js'
import * as pythonDetector from './modules/python/detector.js'
import { acquireCrossProcessInstanceLock } from './modules/app/singleInstance.js'
import { waitForDevServerReady } from '../shared/devServerReady.js'
import { createApplicationLifecycle, developmentFaultEnabled } from './bootstrap/lifecycle.js'
import { installStallMonitor } from './modules/telemetry/stallMonitor.js'
import { createServices } from './bootstrap/createServices.js'
import { registerAllIpc, schedulePostWindowServices } from './bootstrap/registerAllIpc.js'

// 降低 Chromium 底层噪声日志，避免 Windows 网络变更监听告警干扰排查
app.commandLine.appendSwitch('log-level', '3')
protocol.registerSchemesAsPrivileged([
  { scheme: 'crafting-image', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: 'price-check-image', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  LOCAL_MEDIA_SCHEME_PRIVILEGE
])

let services = null

const lifecycle = createApplicationLifecycle({
  app,
  BrowserWindow,
  crashReporter,
  dialog,
  globalShortcut,
  ipcMain,
  shell,
  getServices: () => services
})

pythonDetector.configurePythonRuntime({
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath
})

const hasSingleInstanceLock = app.requestSingleInstanceLock()
lifecycle.startupLog.record({
  phase: 'instance-lock',
  outcome: hasSingleInstanceLock ? 'succeeded' : 'stopped',
  reasonCode: hasSingleInstanceLock ? 'none' : 'existing_instance'
})
if (!hasSingleInstanceLock) {
  lifecycle.exitDiagnostics.request('single_instance')
  process.exit(0)
}

function showExistingMainWindow() {
  void services?.windowActivation?.activateMain({ source: 'second-instance' })
}

app.on('second-instance', showExistingMainWindow)

async function startApplication() {
  if (!hasSingleInstanceLock) return
  lifecycle.startupLog.record({ phase: 'app-ready', outcome: 'succeeded', reasonCode: 'none' })
  if (developmentFaultEnabled('--diagnostic-fail-main')) {
    throw new Error('development diagnostic main-process failure')
  }
  if (developmentFaultEnabled('--diagnostic-crash-main-native')) {
    process.crash()
  }

  const crossProcessInstanceLock = await acquireCrossProcessInstanceLock({
    onSecondInstance: showExistingMainWindow
  })
  if (!crossProcessInstanceLock.acquired) {
    lifecycle.exitDiagnostics.request('cross_process_instance')
    lifecycle.startupLog.record({ phase: 'cross-process-lock', outcome: 'stopped', reasonCode: 'existing_instance' })
    process.exit(0)
    return
  }
  lifecycle.startupLog.record({ phase: 'cross-process-lock', outcome: 'succeeded', reasonCode: 'none' })

  services = await createServices({
    app,
    BrowserWindow,
    Menu,
    Tray,
    clipboard,
    dialog,
    nativeImage,
    protocol,
    net,
    screen,
    shell,
    session,
    lifecycle,
    crossProcessInstanceLock
  })

  const ipcHandles = registerAllIpc({ BrowserWindow, ipcMain, lifecycle, services })
  services.dailyUsageService?.start()
  services.featureUsageService?.start()
  services.onboardingTelemetryService?.start()
  services.presenceService?.start()
  services.priceTaskRunner?.start()

  if (process.env.POE_DEV_SERVER_READY_FILE) {
    try {
      await lifecycle.startupTrace.measure('dev-server-ready', () => waitForDevServerReady())
    } catch (error) {
      if (error?.code === 'DEV_SERVER_FAILED' || error?.code === 'DEV_LAUNCHER_EXITED') {
        lifecycle.exitDiagnostics.request('dev_server_unavailable')
        app.exit(1)
        return
      }
      throw error
    }
  }

  installStallMonitor({
    app, powerMonitor, reporter: services.errorDiagnosticsReporter, isShuttingDown: lifecycle.isShuttingDown
  })
  lifecycle.createApplicationWindow()
  schedulePostWindowServices({ app, BrowserWindow, powerMonitor, protocol, net, lifecycle, services, ipcHandles })
  lifecycle.registerAppLifecycleHooks()
}

app.whenReady().then(startApplication).catch((error) => {
  lifecycle.exitDiagnostics.request('startup_initialization_failed')
  lifecycle.startupLog.record({
    phase: 'app-ready',
    outcome: 'failed',
    reasonCode: 'startup_initialization_failed',
    error
  })
  lifecycle.showStartupFailure({ reasonCode: 'startup_initialization_failed' })
  app.exit(1)
})

lifecycle.registerProcessQuitHooks()
