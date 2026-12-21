// 命中浮窗不依赖主界面、功能商店或 Element Plus。保留 hash 路由供预览切换。
import { createApp } from 'vue'
import { createRouter, createWebHashHistory, RouterView } from 'vue-router'
import MechanicFeedbackOverlayView from '../domains/combat/MechanicFeedbackOverlayView.vue'
import { reportStartupEvent } from '../utils/startupReporter.js'

export async function mountMechanicFeedback() {
  const router = createRouter({
    history: createWebHashHistory(),
    routes: [{ path: '/mechanic-feedback-overlay', component: MechanicFeedbackOverlayView }]
  })
  const app = createApp(RouterView)
  app.use(router)
  await router.isReady()
  app.mount('#app')
  window.__appBootstrapped = true
  reportStartupEvent('renderer-mounted')
}
