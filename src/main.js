import { createApp } from 'vue'
import { createPinia } from 'pinia'
import router from './router'
import App from './App.vue'
import { reportStartupEvent } from './utils/startupReporter'
import 'element-plus/es/components/message-box/style/css'
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/notification/style/css'
import './styles/index.less'
import { syncMainWindowTheme } from './theme/mainWindowTheme'
import { installDisableF5RefreshGuard } from './utils/disableF5Refresh'

installDisableF5RefreshGuard()

let rendererMounted = false

window.addEventListener('error', (event) => {
  if (!rendererMounted) reportStartupEvent('renderer-error', event.error || event)
})

window.addEventListener('unhandledrejection', (event) => {
  if (!rendererMounted) reportStartupEvent('renderer-unhandled-rejection', event.reason || event)
})

const bootstrap = async () => {
  const app = createApp(App)
  const pinia = createPinia()

  app.use(pinia)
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
})

