import { createPagePreloader } from './pagePreloader'

export const pageLoaders = Object.freeze({
  '/': () => import('../domains/dashboard/DashboardRouteView.vue'),
  '/items': () => import('../domains/items/ItemsView.vue'),
  '/bag': () => import('../domains/bag/BagView.vue'),
  '/sanctum': () => import('../domains/sanctum/SanctumView.vue'),
  '/map': () => import('../domains/map/MapView.vue'),
  '/combat': () => import('../domains/combat/CombatView.vue'),
  '/story': () => import('../domains/story/StoryView.vue'),
  '/regex': () => import('../domains/regex/RegexView.vue'),
  '/recipe': () => import('../domains/shop/RecipeView.vue'),
  '/craft-planner': () => import('../domains/crafting/CraftPlannerView.vue'),
  '/price-check': () => import('../domains/priceCheck/PriceCheckView.vue'),
  '/stash-valuation': () => import('../domains/stashValuation/StashValuationView.vue'),
  '/valuable-bases': () => import('../domains/valuableBases/ValuableBasesView.vue'),
  '/faustus': () => import('../domains/faustus/FaustusView.vue'),
  '/puzzle': () => import('../domains/puzzle/PuzzleView.vue'),
  '/tools': () => import('../domains/tools/ToolsView.vue'),
  '/pob-export': () => import('../domains/pobExport/PobExportView.vue'),
  '/localization': () => import('../domains/localization/GameLocalizationView.vue'),
  '/settings': () => import('../domains/settings/SettingsView.vue')
})

export const preloadPage = createPagePreloader(pageLoaders)
