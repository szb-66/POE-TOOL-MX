export const DASHBOARD_MODULE_GROUPS = Object.freeze([
  Object.freeze({
    id: 'detection',
    title: '检测',
    displayTitle: '刷图伴随',
    subtitle: '进图期间常驻运行，自动喝药、玩法洗词、极速存包与悬停查价',
    moduleIds: Object.freeze(['bag', 'combat', 'mechanicRoller', 'shop', 'priceCheck'])
  }),
  Object.freeze({
    id: 'manufacturing',
    title: '制造',
    displayTitle: '洗图与做装',
    subtitle: '整理地图词缀或打造装备时按需启动',
    moduleIds: Object.freeze(['map', 'items'])
  })
])

export function groupDashboardModules(modules = []) {
  const modulesById = new Map(modules.map(module => [module.id, module]))

  return DASHBOARD_MODULE_GROUPS.map(group => ({
    ...group,
    modules: group.moduleIds
      .map(moduleId => modulesById.get(moduleId))
      .filter(Boolean)
  }))
}
