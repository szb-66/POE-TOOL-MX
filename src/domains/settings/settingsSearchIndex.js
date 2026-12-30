export const SETTINGS_TAB_LABELS = Object.freeze({
  general: '通用',
  automation: '自动操作',
  detection: '界面识别',
  overlay: '覆盖层',
  system: '系统',
  feedback: '问题反馈',
  about: '关于'
})

export const SETTINGS_SECTION_ANCHORS = Object.freeze({
  general: Object.freeze(['server-mode', 'appearance', 'account', 'shortcuts']),
  automation: Object.freeze(['item-positions', 'currency-positions', 'inventory-grid', 'timing']),
  detection: Object.freeze(['interface-detection', 'stash-tabs']),
  overlay: Object.freeze(['overlay-appearance']),
  system: Object.freeze(['updates', 'analysis-rules', 'client-logs', 'window-behavior', 'dpi', 'config-transfer', 'danger-zone']),
  feedback: Object.freeze(['feedback']),
  about: Object.freeze(['about'])
})

const RAW_SETTINGS_SEARCH_ITEMS = [
  {
    id: 'general.server-mode',
    title: '游戏服务器 / 区服切换',
    description: '打开左上角区服选择，确认切换后重启助手',
    tab: 'general',
    sectionId: 'server-mode',
    keywords: ['区服', '国服', '国际服', '服务器', '切服', '新手引导', '新手向导', 'server', 'qufu', 'qf']
  },
  {
    id: 'general.appearance',
    title: '外观与主题',
    description: '切换跟随系统、暗色或亮色主窗口主题',
    tab: 'general',
    sectionId: 'appearance',
    keywords: ['主题', '外观', '暗色', '深色', '亮色', '浅色', '跟随系统', 'theme', 'dark', 'light', 'waiguan', 'zhuti']
  },
  {
    id: 'general.account',
    title: '官网账号与赛季',
    description: '登录流放之路官网账号并选择当前赛季',
    tab: 'general',
    sectionId: 'account',
    keywords: ['账号', '登录', '赛季', 'cookie', 'poesessid', 'token', 'account', 'league', 'zhanghao', 'saiji']
  },
  {
    id: 'general.shortcuts',
    title: '快捷键与生效范围',
    description: '设置急停、做装、洗图、查价热键及前台生效范围',
    tab: 'general',
    sectionId: 'shortcuts',
    keywords: ['快捷键', '热键', '急停', '紧急停止', '前台生效', '生效范围', '查价快捷键', '一键回城', 'shortcut', 'hotkey', 'kuaijiejian', 'kjj', 'jiting']
  },
  {
    id: 'automation.inventory-grid',
    title: '背包网格与判空阈值',
    description: '一键框选 12×5 游戏背包区域并设置连续空格判空',
    tab: 'automation',
    sectionId: 'inventory-grid',
    keywords: ['背包', '背包网格', '背包坐标', '12x5', '连续空格', '判空', 'inventory', 'grid', 'bag', 'beibao', 'bb']
  },
  {
    id: 'automation.item-positions',
    title: '制作物品位置',
    description: '标记游戏里待制作装备所在的屏幕坐标',
    tab: 'automation',
    sectionId: 'item-positions',
    keywords: ['物品位置', '物品坐标', '装备位置', '做装位置', 'item', 'position', 'wupin', 'wp']
  },
  {
    id: 'automation.currency-positions',
    title: '通货坐标',
    description: '标记仓库中改造石、混沌石、点金石等通货位置',
    tab: 'automation',
    sectionId: 'currency-positions',
    keywords: ['通货', '通货坐标', '改造石', '混沌石', '点金石', '重铸石', '蜕变石', '崇高石', 'currency', 'tonghuo', 'th']
  },
  {
    id: 'automation.timing',
    title: '操作延迟与节奏适配',
    description: '配置自动适配或自定义固定节奏，查看本机环境画像与高级底层时序',
    tab: 'automation',
    sectionId: 'timing',
    keywords: ['延迟', '操作延迟', '时序', '节奏模式', '自动适配', '自定义固定', '本机画像', '等待时间', '按键保持', '高级时序', 'timing', 'delay', 'yanchi', 'yc']
  },
  {
    id: 'detection.interface-detection',
    title: '游戏界面检测',
    description: '统一管理存取、配方、君锋镇、魔物园、浮士德、圣所等全部界面识别模板与匹配阈值',
    tab: 'detection',
    sectionId: 'interface-detection',
    keywords: ['界面识别', '界面检测', '仓库标题', '背包标题', '君锋镇', '军锋镇', '异界冒险', '收获面板', '魔物园', '猎魔笔记', '浮士德', '商人面板', '圣所', '模板', '匹配阈值', 'detection', 'template', 'jiemian', 'shibie', 'junfengzhen', 'jfz', 'mowuyuan', 'fushide', 'shengsuo']
  },
  {
    id: 'detection.stash-tabs',
    title: '通货仓库页自动选择',
    description: '框选仓库页签列表区域，实现做装洗图前自动切到通货页',
    tab: 'detection',
    sectionId: 'stash-tabs',
    keywords: ['仓库页', '仓库页识别', '自动选仓', '通货页', '页签', 'stash', 'tab', 'cangku', 'ck']
  },
  {
    id: 'overlay.overlay-appearance',
    title: '覆盖层外观、字号与查价预览',
    description: '设置悬浮窗字号倍率、背景模式、模糊度、遮罩透明度并预览效果',
    tab: 'overlay',
    sectionId: 'overlay-appearance',
    keywords: ['覆盖层', '浮窗', '悬浮窗', '字号', '字体', '字体大小', '放大', '背景', '背景模糊', '透明度', '查价预览', 'overlay', 'font', 'scale', 'zihao', 'ziti', 'fuchuang', 'fugai', 'beijing']
  },
  {
    id: 'system.updates',
    title: '应用更新、更新通道与下载源',
    description: '选择稳定版或测试版更新通道、切换 CNB 或 GitHub 下载源并检查新版本',
    tab: 'system',
    sectionId: 'updates',
    keywords: ['更新', '应用更新', '下载源', '更新通道', '稳定版', '测试版', 'beta', '检查更新', '自动更新', 'cnb', 'github', 'update', 'gengxin', 'gx']
  },
  {
    id: 'system.analysis-rules',
    title: '物品分析规则热更新',
    description: '查看物品解析与查价规则版本，检查云端热更或切回内置规则',
    tab: 'system',
    sectionId: 'analysis-rules',
    keywords: ['规则', '热更新', '规则热更新', '物品分析', '分析规则', '查价规则', '解析规则', '内置规则', '云端规则', 'rules', 'hotfix', 'guize', 'regengxin']
  },
  {
    id: 'system.client-logs',
    title: '游戏日志联动（Client.txt）',
    description: '用于地图追踪自动计时、安全区自动暂停与查看最近日志事件',
    tab: 'system',
    sectionId: 'client-logs',
    keywords: ['日志', 'client.txt', 'client', '日志联动', '地图追踪', '地图跟踪', '刷图计时', '安全区', '安全区暂停', '事件', 'log', 'rizhi', 'rz']
  },
  {
    id: 'system.window-behavior',
    title: '关闭行为与游戏窗口名称',
    description: '设置关闭主窗口时退回托盘或退出、自定义游戏窗口标题与调试模式',
    tab: 'system',
    sectionId: 'window-behavior',
    keywords: ['关闭', '托盘', '最小化', '退出', '窗口名称', '窗口标题', '进程名', '调试模式', 'tray', 'window', 'tuopan', 'guanbi', 'chuangkou']
  },
  {
    id: 'system.dpi',
    title: '屏幕 DPI 缩放',
    description: '自动识别或手动填写游戏窗口所在显示器的缩放倍率',
    tab: 'system',
    sectionId: 'dpi',
    keywords: ['dpi', '缩放', '分辨率', '倍率', '高分屏', 'scale', 'suofang', 'sf']
  },
  {
    id: 'system.config-transfer',
    title: '配置迁移（导入与导出）',
    description: '导出本地备份或导入他人的预设与配置包',
    tab: 'system',
    sectionId: 'config-transfer',
    keywords: ['配置迁移', '导入', '导出', '备份', '迁移', 'backup', 'export', 'import', 'config', 'qianyi', 'beifen']
  },
  {
    id: 'system.danger-zone',
    title: '重置所有设置（危险操作）',
    description: '清空设备坐标、识别区域与普通快捷键并恢复默认配置',
    tab: 'system',
    sectionId: 'danger-zone',
    keywords: ['重置', '重置设置', '恢复默认', '清空', '危险操作', 'reset', 'danger', 'chongzhi', 'cz']
  },
  {
    id: 'feedback.feedback',
    title: '问题反馈与回复',
    description: '提交使用问题或功能建议，查看开发者回复进度',
    tab: 'feedback',
    sectionId: 'feedback',
    keywords: ['反馈', '问题反馈', '报错', '建议', 'bug', 'feedback', 'fankui', 'fk']
  },
  {
    id: 'about.about',
    title: '关于流放助手',
    description: '查看当前版本号、GitHub 项目地址与常见问题说明',
    tab: 'about',
    sectionId: 'about',
    keywords: ['关于', '版本', '版本号', 'github', '帮助', 'about', 'version', 'guanyu', 'banben']
  }
]

export const SETTINGS_SEARCH_ITEMS = Object.freeze(
  RAW_SETTINGS_SEARCH_ITEMS.map((item) => Object.freeze({
    ...item,
    tabLabel: SETTINGS_TAB_LABELS[item.tab] || item.tab,
    keywords: Object.freeze([...item.keywords])
  }))
)

function normalizeQuery(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function scoreToken(item, token) {
  const title = item.title.toLowerCase()
  const description = item.description.toLowerCase()
  const tabLabel = item.tabLabel.toLowerCase()
  const sectionId = item.sectionId.toLowerCase()
  const keywords = item.keywords.map(k => k.toLowerCase())

  let score = 0
  if (title === token) score = Math.max(score, 100)
  else if (title.startsWith(token)) score = Math.max(score, 75)
  else if (title.includes(token)) score = Math.max(score, 55)

  for (const kw of keywords) {
    if (kw === token) score = Math.max(score, 65)
    else if (kw.startsWith(token)) score = Math.max(score, 45)
    else if (kw.includes(token)) score = Math.max(score, 30)
  }

  if (tabLabel === token) score = Math.max(score, 40)
  else if (tabLabel.includes(token)) score = Math.max(score, 20)

  if (description.includes(token)) score = Math.max(score, 18)
  if (sectionId.includes(token)) score = Math.max(score, 15)

  return score
}

export function searchSettingsItems(query, { limit = 8 } = {}) {
  const normalized = normalizeQuery(query)
  if (!normalized) return []
  const tokens = normalized.split(/\s+/).filter(Boolean)
  if (!tokens.length) return []

  const ranked = []
  for (let index = 0; index < SETTINGS_SEARCH_ITEMS.length; index += 1) {
    const item = SETTINGS_SEARCH_ITEMS[index]
    let totalScore = 0
    let matchedAll = true
    for (const token of tokens) {
      const tokenScore = scoreToken(item, token)
      if (tokenScore <= 0) {
        matchedAll = false
        break
      }
      totalScore += tokenScore
    }
    if (matchedAll) {
      ranked.push({ item, score: totalScore, index })
    }
  }

  ranked.sort((a, b) => (b.score - a.score) || (a.index - b.index))
  return ranked.slice(0, Math.max(1, limit)).map(entry => entry.item)
}

export function resolveSettingsSectionTarget(tab, sectionId) {
  const normalizedSection = typeof sectionId === 'string' ? sectionId.trim() : ''
  if (!normalizedSection) return null

  if (typeof tab === 'string' && Object.hasOwn(SETTINGS_SECTION_ANCHORS, tab)) {
    if (SETTINGS_SECTION_ANCHORS[tab].includes(normalizedSection)) {
      return { tab, sectionId: normalizedSection }
    }
  }

  for (const [candidateTab, anchors] of Object.entries(SETTINGS_SECTION_ANCHORS)) {
    if (anchors.includes(normalizedSection)) {
      return { tab: candidateTab, sectionId: normalizedSection }
    }
  }
  return null
}
