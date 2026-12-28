import { availableFeatureCatalog } from '../../features/featureCatalog.js'

export const COMMAND_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'feature', label: '功能页面' }),
  Object.freeze({ id: 'settings', label: '常用设置' }),
  Object.freeze({ id: 'action', label: '快捷动作' })
])

const CATEGORY_LABEL_MAP = Object.freeze(
  Object.fromEntries(COMMAND_CATEGORIES.map(item => [item.id, item.label]))
)

const settingTarget = (definition) => Object.freeze({
  route: `/settings?tab=${definition.tab}&section=${definition.section}`,
  keywords: Object.freeze([]),
  ...definition
})

export const SETTINGS_QUICK_TARGETS = Object.freeze([
  settingTarget({
    id: 'settings:appearance',
    title: '外观与深浅主题',
    subtitle: '主窗口跟随系统、亮色或暗色主题',
    tab: 'general',
    section: 'appearance',
    keywords: Object.freeze(['waiguan', 'zhuti', 'zt', '外观', '主题', '暗色', '亮色', '深色', 'theme', 'appearance'])
  }),
  settingTarget({
    id: 'settings:account',
    title: '官网账号与赛季',
    subtitle: '登录官网账号、切换当前游玩赛季',
    tab: 'general',
    section: 'account',
    keywords: Object.freeze(['zhanghao', 'zh', 'saiji', 'sj', '账号', '登录', '赛季', 'poesessid', 'account', 'league'])
  }),
  settingTarget({
    id: 'settings:shortcuts',
    title: '全局快捷键设置',
    subtitle: '修改紧急停止、开始制作、查价与生效范围',
    tab: 'general',
    section: 'shortcuts',
    keywords: Object.freeze(['kuaijiejian', 'kjj', 'rekey', '快捷键', '热键', '急停', '按键', 'shortcut', 'hotkey'])
  }),
  settingTarget({
    id: 'settings:item-positions',
    title: '物品与制作坐标',
    subtitle: '校准普通做装、精华与庄园物品位坐标',
    tab: 'automation',
    section: 'item-positions',
    keywords: Object.freeze(['zuobiao', 'zb', 'wupin', '坐标', '物品位置', '做装坐标', 'position'])
  }),
  settingTarget({
    id: 'settings:currency-positions',
    title: '通货仓库坐标',
    subtitle: '校准改造石、增幅石、混沌石等通货坐标',
    tab: 'automation',
    section: 'currency-positions',
    keywords: Object.freeze(['tonghuo', 'th', 'zuobiao', '通货', '改造石', '混沌石', '坐标', 'currency'])
  }),
  settingTarget({
    id: 'settings:inventory-grid',
    title: '背包网格校准',
    subtitle: '框选背包区域与空位阈值设置',
    tab: 'automation',
    section: 'inventory-grid',
    keywords: Object.freeze(['beibao', 'bb', 'wangge', '背包', '网格', '入库', 'inventory', 'grid'])
  }),
  settingTarget({
    id: 'settings:timing',
    title: '操作速度与延迟',
    subtitle: '调节自动化点击间隔与节奏参数',
    tab: 'automation',
    section: 'timing',
    keywords: Object.freeze(['sudu', 'yanchi', 'yc', '速度', '延迟', '节奏', 'timing', 'delay'])
  }),
  settingTarget({
    id: 'settings:interface-detection',
    title: '游戏界面识别',
    subtitle: '校准仓库、背包与君锋镇收获面板标题识别',
    tab: 'detection',
    section: 'interface-detection',
    keywords: Object.freeze(['jiemian', 'shibie', 'jm', '界面识别', '特征', '检测', 'detection', '君锋镇', '军锋镇', '异界冒险', '收获面板', 'junfengzhen', 'jfz'])
  }),
  settingTarget({
    id: 'settings:stash-tabs',
    title: '仓库页签选择',
    subtitle: '配置混沌配方与仓库自动扫描页签',
    tab: 'detection',
    section: 'stash-tabs',
    keywords: Object.freeze(['cangku', 'yeqian', 'ck', '仓库', '页签', 'stash', 'tabs'])
  }),
  settingTarget({
    id: 'settings:overlay-appearance',
    title: '浮窗外观与透明度',
    subtitle: '自定义游戏内浮窗背景、透明度与样式',
    tab: 'overlay',
    section: 'overlay-appearance',
    keywords: Object.freeze(['fuchuang', 'fc', 'toumingdu', '浮窗', '悬浮窗', '背景', '透明度', 'overlay'])
  }),
  settingTarget({
    id: 'settings:updates',
    title: '应用更新与下载源',
    subtitle: '检查新版本、切换更新方式与下载源',
    tab: 'system',
    section: 'updates',
    keywords: Object.freeze(['gengxin', 'gx', 'banben', '更新', '升级', '版本', '下载源', 'update'])
  }),
  settingTarget({
    id: 'settings:client-logs',
    title: '游戏日志联动',
    subtitle: 'Client.txt 地图追踪与安全区自动暂停',
    tab: 'system',
    section: 'client-logs',
    keywords: Object.freeze(['rizhi', 'rz', 'client', '日志', 'client.txt', '安全区', '地图追踪', '地图跟踪', '刷图计时', 'log'])
  }),
  settingTarget({
    id: 'settings:window-behavior',
    title: '窗口关闭与托盘行为',
    subtitle: '设置关闭主窗口时最小化托盘或直接退出',
    tab: 'system',
    section: 'window-behavior',
    keywords: Object.freeze(['tuopan', 'tp', 'guanbi', '托盘', '关闭窗口', '最小化', 'tray', 'window'])
  }),
  settingTarget({
    id: 'settings:dpi',
    title: '缩放倍率与游戏窗口',
    subtitle: '自动/手动 DPI 缩放与游戏窗口标题识别',
    tab: 'system',
    section: 'dpi',
    keywords: Object.freeze(['dpi', 'suofang', 'sf', 'chuangkou', '缩放', '分辨率', '游戏窗口', '标题'])
  }),
  settingTarget({
    id: 'settings:config-transfer',
    title: '配置导入与导出',
    subtitle: '备份或迁移全部本地配置与预设',
    tab: 'system',
    section: 'config-transfer',
    keywords: Object.freeze(['daoru', 'daochu', 'beifen', '导入', '导出', '备份', '迁移', 'transfer', 'backup'])
  }),
  settingTarget({
    id: 'settings:danger-zone',
    title: '重置所有设置',
    subtitle: '恢复默认坐标、快捷键与通用配置（危险操作）',
    tab: 'system',
    section: 'danger-zone',
    keywords: Object.freeze(['chongzhi', 'cz', 'weixian', '重置', '恢复默认', '清空', '危险', 'reset', 'danger'])
  }),
  settingTarget({
    id: 'settings:feedback',
    title: '问题反馈与回复',
    subtitle: '提交使用反馈、查看我的反馈与管理员回复',
    tab: 'feedback',
    section: 'feedback',
    keywords: Object.freeze(['fankui', 'fk', 'bug', '反馈', '问题', '报错', 'feedback'])
  }),
  settingTarget({
    id: 'settings:about',
    title: '关于流放助手',
    subtitle: '查看当前版本、许可协议与说明信息',
    tab: 'about',
    section: 'about',
    keywords: Object.freeze(['guanyu', 'gy', '关于', '版本', 'about'])
  })
])

function isFeatureSupported(feature, capabilities) {
  if (!capabilities || !Object.hasOwn(capabilities, feature.id)) return true
  return capabilities[feature.id]?.available !== false
}

export function buildQuickCommandIndex({
  catalog = availableFeatureCatalog(),
  disabledFeatureIds = [],
  capabilities = null,
  serverId = 'cn',
  emergencyStopShortcut = 'Alt+3',
  resolvedTheme = 'dark'
} = {}) {
  const disabledSet = new Set(Array.isArray(disabledFeatureIds) ? disabledFeatureIds : [])
  const commands = []

  commands.push({
    id: 'feature:dashboard',
    category: 'feature',
    categoryLabel: CATEGORY_LABEL_MAP.feature,
    title: '首页',
    subtitle: '玩家快捷启动台、一键开刷与模块状态总览',
    badge: '',
    route: '/',
    action: { type: 'navigate', path: '/' },
    keywords: ['shouye', 'sy', 'zhuye', '主页', '看板', '一键开刷', 'dashboard', 'home'],
    priority: 5,
    disabledFeature: false
  })

  for (const feature of catalog) {
    if (!feature.navigation || !feature.route) continue
    if (!isFeatureSupported(feature, capabilities)) continue
    const disabled = disabledSet.has(feature.id)
    commands.push({
      id: `feature:${feature.id}`,
      category: 'feature',
      categoryLabel: CATEGORY_LABEL_MAP.feature,
      title: feature.fullLabel || feature.label,
      subtitle: feature.tagline || `打开${feature.fullLabel || feature.label}页面`,
      badge: disabled ? '点击添加并打开' : '',
      route: feature.route,
      featureId: feature.id,
      action: disabled
        ? { type: 'enable-and-navigate', featureId: feature.id, path: feature.route }
        : { type: 'navigate', path: feature.route },
      keywords: [feature.id, ...(feature.keywords || [])],
      priority: disabled ? 26 : 10,
      disabledFeature: disabled
    })
  }

  const valuableBasesFeature = catalog.find(item => item.id === 'valuable-bases')
  if (valuableBasesFeature && isFeatureSupported(valuableBasesFeature, capabilities)) {
    const vbDisabled = disabledSet.has('valuable-bases')
    const bossProfitRoute = '/valuable-bases?tab=boss-profit'
    commands.push({
      id: 'feature:boss-profit',
      category: 'feature',
      categoryLabel: CATEGORY_LABEL_MAP.feature,
      title: 'Boss 利润',
      subtitle: '行情收益 → Boss 利润 · 终局 Boss 门票成本、掉落期望、ROI 与 D/h 计算',
      badge: vbDisabled ? '点击添加并打开' : '行情收益 → Boss 利润',
      route: bossProfitRoute,
      featureId: 'valuable-bases',
      action: vbDisabled
        ? { type: 'enable-and-navigate', featureId: 'valuable-bases', path: bossProfitRoute }
        : { type: 'navigate', path: bossProfitRoute },
      keywords: ['boss', 'boss利润', 'boss收益', '门票', '掉率', '终局boss', 't17', 'ubers', 'profit'],
      priority: vbDisabled ? 25 : 9,
      disabledFeature: vbDisabled
    })
  }

  const bagFeature = catalog.find(item => item.id === 'bag')
  if (bagFeature && isFeatureSupported(bagFeature, capabilities)) {
    const bagDisabled = disabledSet.has('bag')
    const recipeRoute = '/bag?tab=pickup&section=recipe'
    commands.push({
      id: 'feature:bag-recipe',
      category: 'feature',
      categoryLabel: CATEGORY_LABEL_MAP.feature,
      title: '商店配方取件',
      subtitle: '存取 → 取件 · 混沌/机会/富豪/崇高/幻色/工匠/链结配方与自动取件',
      badge: bagDisabled ? '点击添加并打开' : '存取 → 取件',
      route: recipeRoute,
      featureId: 'bag',
      action: bagDisabled
        ? { type: 'enable-and-navigate', featureId: 'bag', path: recipeRoute }
        : { type: 'navigate', path: recipeRoute },
      keywords: ['peifang', 'pf', '配方', '混沌配方', '商店配方', '商城配方', '商城', '搬砖', 'recipe', 'chaos'],
      priority: bagDisabled ? 25 : 9,
      disabledFeature: bagDisabled
    })
  }

  if (serverId === 'international') {
    commands.push({
      id: 'feature:localization',
      category: 'feature',
      categoryLabel: CATEGORY_LABEL_MAP.feature,
      title: '游戏汉化',
      subtitle: 'Steam / 官网独立版本体汉化；市集翻译仅支持 Steam 国际服',
      badge: '国际服',
      route: '/localization',
      action: { type: 'navigate', path: '/localization' },
      keywords: ['hanhua', 'hh', 'youxihanhua', '汉化', '翻译', 'steam', '官网', '独立版', 'standalone', 'localization'],
      priority: 12,
      disabledFeature: false
    })
  }

  commands.push(
    {
      id: 'action:emergency-stop',
      category: 'action',
      categoryLabel: CATEGORY_LABEL_MAP.action,
      title: '紧急停止全部任务',
      subtitle: '立即安全中止所有正在运行的自动化脚本与辅助',
      badge: emergencyStopShortcut || 'Alt+3',
      route: null,
      action: { type: 'emergency-stop' },
      keywords: ['jiting', 'jt', 'tingzhi', 'tz', '急停', '紧急停止', '全部停止', 'stop', 'emergency'],
      priority: 8,
      disabledFeature: false
    },
    {
      id: 'action:toggle-theme',
      category: 'action',
      categoryLabel: CATEGORY_LABEL_MAP.action,
      title: resolvedTheme === 'dark' ? '切换为亮色主题' : '切换为深色主题',
      subtitle: '立即切换主窗口明暗视觉风格',
      badge: resolvedTheme === 'dark' ? '当前深色' : '当前亮色',
      route: null,
      action: { type: 'toggle-theme' },
      keywords: ['zhuti', 'zt', 'qiehuan', '主题', '深色', '亮色', '夜间', '暗黑', 'theme', 'dark', 'light'],
      priority: 14,
      disabledFeature: false
    },
    {
      id: 'action:refresh-status',
      category: 'action',
      categoryLabel: CATEGORY_LABEL_MAP.action,
      title: '刷新游戏窗口与状态',
      subtitle: '重新检测游戏客户端窗口、DPI 与显示模式',
      badge: '',
      route: null,
      action: { type: 'refresh-status' },
      keywords: ['shuaxin', 'sx', 'jiance', '刷新', '重新检测', '状态', '窗口', 'dpi', 'refresh'],
      priority: 16,
      disabledFeature: false
    },
    {
      id: 'action:open-onboarding',
      category: 'action',
      categoryLabel: CATEGORY_LABEL_MAP.action,
      title: '切换游戏区服',
      subtitle: '选择国服或国际服，确认后重启助手',
      badge: '左上角区服标签',
      route: null,
      action: { type: 'open-onboarding' },
      keywords: ['xinshou', 'xs', 'xiangdao', 'xd', '新手向导', '切服', '区服', '国服', '国际服', '服务器', 'server', 'qufu', 'qf', 'onboarding', 'wizard'],
      priority: 18,
      disabledFeature: false
    },
    {
      id: 'action:open-more-features',
      category: 'action',
      categoryLabel: CATEGORY_LABEL_MAP.action,
      title: '管理侧边栏功能模块',
      subtitle: '打开「更多功能」弹窗增删侧边栏入口或恢复默认布局',
      badge: '',
      route: null,
      action: { type: 'open-more-features' },
      keywords: ['gengduo', 'gd', 'mokuai', 'cebianlan', '更多', '模块', '侧边栏', '管理', 'features'],
      priority: 20,
      disabledFeature: false
    }
  )

  for (const target of SETTINGS_QUICK_TARGETS) {
    commands.push({
      id: target.id,
      category: 'settings',
      categoryLabel: CATEGORY_LABEL_MAP.settings,
      title: target.title,
      subtitle: target.subtitle,
      badge: '设置',
      route: target.route,
      tab: target.tab,
      section: target.section,
      action: { type: 'navigate', path: target.route },
      keywords: [...target.keywords, target.tab, target.section],
      priority: 22,
      disabledFeature: false
    })
  }

  return commands
}

function isSubsequence(needle, haystack) {
  if (!needle || !haystack || needle.length > haystack.length) return false
  let i = 0
  for (let j = 0; j < haystack.length && i < needle.length; j += 1) {
    if (haystack[j] === needle[i]) i += 1
  }
  return i === needle.length
}

function scoreToken(command, token) {
  const title = String(command.title || '').toLowerCase()
  const subtitle = String(command.subtitle || '').toLowerCase()
  const route = String(command.route || '').toLowerCase()
  const keywords = Array.isArray(command.keywords)
    ? command.keywords.map(item => String(item || '').toLowerCase())
    : []

  if (title === token) return 120
  if (title.startsWith(token)) return 95
  if (keywords.some(kw => kw === token)) return 90
  if (title.includes(token)) return 78
  if (keywords.some(kw => kw.startsWith(token))) return 72
  if (keywords.some(kw => kw.includes(token))) return 56
  if (subtitle.includes(token)) return 36
  if (route && route.includes(token)) return 26
  if (token.length >= 2 && (isSubsequence(token, title) || keywords.some(kw => isSubsequence(token, kw)))) {
    return 18
  }
  return 0
}

export function scoreQuickCommand(command, query = '') {
  const normalized = String(query || '').trim().toLowerCase()
  const basePriority = Number.isFinite(command?.priority) ? command.priority : 30
  if (!normalized) {
    return Math.max(1, 100 - basePriority)
  }

  const tokens = normalized.split(/\s+/).filter(Boolean)
  let total = 0
  for (const token of tokens) {
    const score = scoreToken(command, token)
    if (score <= 0) return 0
    total += score
  }

  // 相同匹配度下，已启用模块与高频核心项略靠前
  const statusBonus = command.disabledFeature ? -4 : 6
  const priorityBonus = Math.max(0, 10 - Math.floor(basePriority / 5))
  return total + statusBonus + priorityBonus
}

export function searchQuickCommands(commands = [], query = '', { limit = 30 } = {}) {
  const normalized = String(query || '').trim()
  const scored = []
  for (const command of commands) {
    const score = scoreQuickCommand(command, normalized)
    if (score > 0) scored.push({ command, score })
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    const pa = Number.isFinite(a.command.priority) ? a.command.priority : 30
    const pb = Number.isFinite(b.command.priority) ? b.command.priority : 30
    if (pa !== pb) return pa - pb
    return String(a.command.title || '').localeCompare(String(b.command.title || ''), 'zh-CN')
  })
  return scored.slice(0, limit).map(item => item.command)
}
