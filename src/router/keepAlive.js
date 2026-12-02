export const MAIN_VIEW_KEEP_ALIVE_MAX = 16

export const FEATURE_VIEW_COMPONENT_NAMES = Object.freeze({
  items: 'ItemsView',
  bag: 'BagView',
  sanctum: 'SanctumView',
  map: 'MapView',
  combat: 'CombatView',
  story: 'StoryView',
  regex: 'RegexView',
  recipe: 'RecipeView',
  'craft-planner': 'CraftPlannerView',
  'price-check': 'PriceCheckView',
  'stash-valuation': 'StashValuationView',
  faustus: 'FaustusView',
  puzzle: 'PuzzleView',
  tools: 'ToolsView',
  'pob-export': 'PobExportView'
})

export function resolveExcludedKeepAliveNames(disabledFeatureIds = []) {
  const excluded = []
  for (const id of disabledFeatureIds) {
    const componentName = FEATURE_VIEW_COMPONENT_NAMES[id]
    if (componentName) excluded.push(componentName)
  }
  return excluded
}
