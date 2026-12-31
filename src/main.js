import { createApp } from 'vue'
import { createPinia } from 'pinia'
import router from './router'
import App from './App.vue'
import { reportStartupEvent } from './utils/startupReporter'
import { reportRuntimeError } from './utils/runtimeErrorReporter'
import { isBenignResizeObserverError } from '../shared/runtimeErrorNoise.js'
import 'element-plus/es/components/message-box/style/css'
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/notification/style/css'
import './styles/index.less'
import { syncMainWindowTheme } from './theme/mainWindowTheme'
import { installDisableF5RefreshGuard } from './utils/disableF5Refresh'

installDisableF5RefreshGuard()

let rendererMounted = false

window.addEventListener('error', (event) => {
  const message = event?.error?.message || event?.message || ''
  if (isBenignResizeObserverError({ error: event?.error || null, message })) return
  if (!rendererMounted) reportStartupEvent('renderer-error', event.error || event)
  reportRuntimeError({
    moduleKey: 'renderer_runtime',
    errorCode: 'WINDOW_ERROR',
    error: event?.error || null,
    message,
    stage: 'window.error'
  })
})

window.addEventListener('unhandledrejection', (event) => {
  if (!rendererMounted) reportStartupEvent('renderer-unhandled-rejection', event.reason || event)
  reportRuntimeError({
    moduleKey: 'renderer_runtime',
    errorCode: 'UNHANDLED_REJECTION',
    error: event?.reason instanceof Error ? event.reason : null,
    message: event?.reason instanceof Error ? event.reason.message : String(event?.reason || ''),
    stage: 'window.unhandledrejection'
  })
})

const bootstrap = async () => {
  const app = createApp(App)
  const pinia = createPinia()

  app.config.errorHandler = (err, _instance, info) => {
    reportRuntimeError({
      moduleKey: 'renderer_runtime',
      errorCode: 'VUE_ERROR',
      error: err instanceof Error ? err : null,
      message: err instanceof Error ? err.message : String(err || ''),
      stage: String(info || 'vue')
    })
    console.error('[Vue errorHandler]', info, err)
  }

  app.use(pinia)
  router.beforeEach(to => {
    window.electronAPI?.stallPage?.(to.path.slice(1) || 'dashboard')
  })
  app.use(router)
  await router.isReady()
  syncMainWindowTheme(router.currentRoute.value)
  app.mount('#app')
  window.__appBootstrapped = true
  reportStartupEvent('renderer-mounted')
  rendererMounted = true
}

void bootstrap().catch((error) => {
  window.__bootstrapError = String(error?.message || error)
  reportStartupEvent('renderer-bootstrap-failed', error)
  reportRuntimeError({
    moduleKey: 'renderer_runtime',
    errorCode: 'BOOTSTRAP_FAILED',
    error,
    stage: 'bootstrap'
  })
})

