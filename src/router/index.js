import { currentServer } from '../utils/serverContext.js'
import { createRouter, createWebHashHistory } from 'vue-router'
import { ElMessage } from 'element-plus'
import { pageLoaders } from './pageLoaders'
import { routeTransition } from './transitionState'
import { useFeatureModulesStore } from '@/stores/featureModules'



const routes = [
  { path: '/sanctum-control-overlay', name: 'SanctumControlOverlay', component: () => import('../domains/sanctum/SanctumControlOverlayView.vue'), meta: { noLayout: true } },
  { path: '/sanctum-overlay', name: 'SanctumOverlay', component: () => import('../domains/sanctum/SanctumOverlayView.vue'), meta: { noLayout: true } },
  { path: '/sanctum', name: 'Sanctum', component: pageLoaders['/sanctum'] },
  {
    path: '/',
    name: 'Dashboard',
    component: pageLoaders['/']
  },
  {
    path: '/items',
    name: 'Items',
    component: pageLoaders['/items']
  },
  {
    path: '/bag',
    name: 'Bag',
    component: pageLoaders['/bag']
  },
  {
    path: '/map',
    name: 'Map',
    component: pageLoaders['/map']
  },
  {
    path: '/combat',
    name: 'Combat',
    component: pageLoaders['/combat']
  },
  {
    path: '/story',
    name: 'Story',
    component: pageLoaders['/story']
  },
  {
    path: '/regex',
    name: 'Regex',
    component: pageLoaders['/regex']
  },
  {
    path: '/recipe',
    redirect: { path: '/bag', query: { tab: 'pickup', section: 'recipe' }, replace: true }
  },
  {
    path: '/shop',
    redirect: { path: '/bag', query: { tab: 'pickup', section: 'recipe' }, replace: true }
  },
  {
    path: '/craft-planner',
    name: 'CraftPlanner',
    component: pageLoaders['/craft-planner']
  },
  {
    path: '/price-check',
    name: 'PriceCheck',
    component: pageLoaders['/price-check']
  },
  {
    path: '/stash-valuation',
    name: 'StashValuation',
    component: pageLoaders['/stash-valuation']
  },
  {
    path: '/valuable-bases',
    name: 'ValuableBases',
    component: pageLoaders['/valuable-bases']
  },
  {
    path: '/faustus',
    name: 'Faustus',
    component: pageLoaders['/faustus']
  },
  {
    path: '/puzzle',
    redirect: { path: '/', replace: true }
  },
  {
    path: '/puzzle/:pathMatch(.*)*',
    redirect: { path: '/', replace: true }
  },
  {
    path: '/tools',
    name: 'Tools',
    component: pageLoaders['/tools']
  },
  { path: '/pob-export', name: 'PobExport', component: pageLoaders['/pob-export'] },
  { path: '/challenges', name: 'Challenges', component: pageLoaders['/challenges'] },
  { path: '/localization', name: 'GameLocalization', component: pageLoaders['/localization'] },
  {
    path: '/loading-feedback-overlay',
    name: 'LoadingFeedbackOverlay',
    component: () => import('../domains/overlay/LoadingFeedbackOverlayView.vue'),
    meta: { noLayout: true }
  },
  {
    path: '/recognition-feedback-overlay',
    name: 'RecognitionFeedbackOverlay',
    component: () => import('../domains/overlay/RecognitionFeedbackOverlayView.vue'),
    meta: { noLayout: true }
  },
  {
    path: '/mechanic-feedback-overlay',
    name: 'MechanicFeedbackOverlay',
    component: () => import('../domains/combat/MechanicFeedbackOverlayView.vue'),
    meta: { noLayout: true }
  },
  {
    path: '/settings',
    name: 'Settings',
    component: pageLoaders['/settings']
  },
  {
    path: '/overlay',
    name: 'Overlay',
    component: () => import('../domains/overlay/OverlayView.vue'),
    meta: {
      noLayout: true
    }
  },
  {
    path: '/debug-overlay',
    name: 'DebugOverlay',
    component: () => import('../domains/overlay/DebugOverlay.vue'),
    meta: {
      noLayout: true
    }
  },
  {
    path: '/story-overlay',
    name: 'StoryOverlay',
    component: () => import('../domains/story/StoryOverlayView.vue'),
    meta: {
      noLayout: true
    }
  },
  {
    path: '/bag-stash-overlay',
    name: 'BagStashOverlay',
    component: () => import('../domains/bag/BagStashOverlayView.vue'),
    meta: {
      noLayout: true
    }
  },
  {
    path: '/bestiary-control-overlay',
    name: 'BestiaryControlOverlay',
    component: () => import('../domains/bag/BestiaryControlOverlayView.vue'),
    meta: {
      noLayout: true
    }
  },
  {
    path: '/faustus-reprice-overlay',
    name: 'FaustusRepriceOverlay',
    component: () => import('../domains/faustus/FaustusRepriceOverlayView.vue'),
    meta: {
      noLayout: true
    }
  },
  {
    path: '/chaos-recipe-overlay',
    name: 'ChaosRecipeOverlay',
    component: () => import('../domains/shop/ChaosRecipeOverlayView.vue'),
    meta: {
      noLayout: true
    }
  },
  {
    path: '/chaos-recipe-control-overlay',
    name: 'ChaosRecipeControlOverlay',
    component: () => import('../domains/shop/ChaosRecipeControlOverlayView.vue'),
    meta: {
      noLayout: true
    }
  },
  {
    path: '/coordinate-picker',
    name: 'CoordinatePicker',
    component: () => import('../domains/settings/CoordinatePickerView.vue'),
    meta: {
      noLayout: true
    }
  },
  {
    path: '/price-check-overlay',
    name: 'PriceCheckOverlay',
    component: () => import('../domains/priceCheck/PriceCheckOverlayView.vue'),
    meta: {
      noLayout: true
    }
  },
  {
    path: '/price-check-source-wing',
    name: 'PriceCheckSourceWing',
    component: () => import('../domains/priceCheck/PriceCheckSourceWingView.vue'),
    meta: {
      noLayout: true
    }
  },
  {
    path: '/map-tracker-overlay',
    name: 'MapTrackerOverlay',
    component: () => import('../domains/mapTracker/MapTrackerOverlayView.vue'),
    meta: { noLayout: true }
  },
  {
    path: '/atlas-tree-overlay',
    name: 'AtlasTreeOverlay',
    component: () => import('../domains/map/AtlasTreeOverlayView.vue'),
    meta: { noLayout: true }
  }
]

const router = createRouter({
  history: createWebHashHistory(),
  routes
})

const navigationTokens = new WeakMap()

router.beforeEach((to, from) => {
  if (to.path === '/puzzle' || to.path.startsWith('/puzzle/')) return { path: '/', replace: true }
  if (to.path === '/settings' && to.query.tab === 'localization') return { path: '/localization', replace: true }
  if (to.path === '/localization' && currentServer.id !== 'international') return { path: '/settings', replace: true }
  const capability = currentServer.capabilities[to.path.split('/')[1]]
  if (capability && !capability.available) {
    ElMessage.warning(capability.reason)
    return { path: '/settings', replace: true }
  }
  const featureStore = useFeatureModulesStore()
  const feature = featureStore.moduleForRoute(to.path)
  if (feature && !featureStore.isEnabled(feature.id)) {
    ElMessage.warning(`${feature.label}尚未添加，请从侧边栏“更多”中添加后使用`)
    return from.matched.length ? false : { path: '/', replace: true }
  }
  if (to.meta.noLayout || to.fullPath === from.fullPath) return true
  navigationTokens.set(to, routeTransition.start())
  return true
})

function finishNavigation(to) {
  const token = navigationTokens.get(to)
  if (token !== undefined) routeTransition.finish(token)
}

router.afterEach((to) => finishNavigation(to))
router.onError((_error, to) => finishNavigation(to))

export default router
