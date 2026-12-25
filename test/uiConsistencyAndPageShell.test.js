import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, loadConfigFromFile } from 'vite'

function readRepo(relPath) {
  return readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8')
}

async function withViteServer(t) {
  const { config } = await loadConfigFromFile({ command: 'serve', mode: 'development' })
  const server = await createServer({
    ...config,
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(() => server.close())
  return server
}

const PRIMARY_ROUTE_VIEWS = [
  'src/domains/dashboard/DashboardRouteView.vue',
  'src/domains/combat/CombatView.vue',
  'src/domains/bag/BagView.vue',
  'src/domains/map/MapView.vue',
  'src/domains/regex/RegexView.vue',
  'src/domains/shop/RecipeView.vue',
  'src/domains/items/ItemsView.vue',
  'src/domains/sanctum/SanctumView.vue',
  'src/domains/story/StoryView.vue',
  'src/domains/crafting/CraftPlannerView.vue',
  'src/domains/priceCheck/PriceCheckView.vue',
  'src/domains/stashValuation/StashValuationView.vue',
  'src/domains/valuableBases/ValuableBasesView.vue',
  'src/domains/faustus/FaustusView.vue',
  'src/domains/pobExport/PobExportView.vue',
  'src/domains/puzzle/PuzzleView.vue',
  'src/domains/tools/ToolsView.vue',
  'src/domains/localization/GameLocalizationView.vue',
  'src/domains/settings/SettingsView.vue'
]

test('PrimaryPageShell: 完整编译并暴露标准插槽、锁高模式与滚动控制接口', async (t) => {
  const source = readRepo('src/components/Layout/PrimaryPageShell.vue')
  assert.match(source, /scroll:\s*\{\s*type:\s*String,\s*default:\s*'auto'/)
  assert.match(source, /helpPageId:/)
  assert.match(source, /<slot[^>]*name="tabs"/)
  assert.match(source, /<slot name="tabs-extra"/)
  assert.match(source, /<slot name="toolbar"/)
  assert.match(source, /defineExpose\(\{\s*scrollEl,\s*contentEl,\s*setScrollTop,\s*openHelp\s*\}\)/)

  const server = await withViteServer(t)
  const transformed = await server.transformRequest('/src/components/Layout/PrimaryPageShell.vue')
  assert.ok(transformed?.code, 'PrimaryPageShell.vue Vite 转换应成功')
})

test('PresetBar: 完整编译并被 4 套业务预设栏统一复用', async (t) => {
  const source = readRepo('src/components/common/PresetBar.vue')
  assert.match(source, /modelValue:/)
  assert.match(source, /presets:/)
  assert.match(source, /showDuplicate:/)
  assert.match(source, /defineEmits\(\['update:modelValue', 'change', 'create', 'duplicate', 'rename', 'delete'\]\)/)

  const server = await withViteServer(t)
  const transformed = await server.transformRequest('/src/components/common/PresetBar.vue')
  assert.ok(transformed?.code, 'PresetBar.vue Vite 转换应成功')

  const consumers = [
    'src/components/common/PresetSelector.vue',
    'src/domains/regex/RegexPresetSelector.vue',
    'src/domains/story/StoryView.vue',
    'src/domains/combat/MapMechanicRollerTab.vue'
  ]
  for (const relPath of consumers) {
    const content = readRepo(relPath)
    assert.match(content, /PresetBar/, `${relPath} 应复用统一 PresetBar 组件`)
  }
})

test('页面框架统一性: 全部 19 个一级主窗口路由页均接入 PrimaryPageShell 且移除重复页面大标题', () => {
  for (const relPath of PRIMARY_ROUTE_VIEWS) {
    const content = readRepo(relPath)
    assert.match(content, /<PrimaryPageShell\b/, `${relPath} 必须使用 PrimaryPageShell 作为统一页面骨架`)
    assert.doesNotMatch(content, /<h1\b/i, `${relPath} 不应保留与左侧导航重复的 h1 大标题`)
  }

  // 重点回归校验：无历史布局反模式
  const TOP_TAB_ROUTE_VIEWS = [
    'src/domains/items/ItemsView.vue',
    'src/domains/bag/BagView.vue',
    'src/domains/sanctum/SanctumView.vue',
    'src/domains/map/MapView.vue',
    'src/domains/combat/CombatView.vue',
    'src/domains/regex/RegexView.vue',
    'src/domains/valuableBases/ValuableBasesView.vue',
    'src/domains/puzzle/PuzzleView.vue',
    'src/domains/pobExport/PobExportView.vue',
    'src/domains/settings/SettingsView.vue'
  ]
  for (const relPath of TOP_TAB_ROUTE_VIEWS) {
    const content = readRepo(relPath)
    assert.match(content, /<PrimaryPageShell[\s\S]*?:tabs="/, `${relPath} 必须通过 PrimaryPageShell 声明式 :tabs 渲染顶层页签`)
    assert.match(content, /<PrimaryPageShell[\s\S]*?v-model:active-tab="/, `${relPath} 必须使用 v-model:active-tab 绑定当前顶层页签`)
    assert.doesNotMatch(content, /<el-tabs\b/, `${relPath} 不应直接手写顶层 <el-tabs>`)
    assert.doesNotMatch(content, /:deep\(\.el-tabs__/, `${relPath} 不应残留顶层 .el-tabs__* 样式覆写`)
  }

  const shell = readRepo('src/components/Layout/PrimaryPageShell.vue')
  assert.doesNotMatch(shell, /<el-icon\b/, 'PrimaryPageShell 顶层页签栏应保持纯文字无图标规范')
  const commonLess = readRepo('src/styles/common.less')
  assert.match(commonLess, /\.primary-page__tabs\s*\{[\s\S]*?height:\s*46px;[\s\S]*?padding:\s*0 20px;/, '顶层 Tab 栏必须锁定 46px 高度与 20px 左右内边距')

  const settings = readRepo('src/domains/settings/SettingsView.vue')
  assert.doesNotMatch(settings, /<el-scrollbar\b/, 'SettingsView 应统一使用 PrimaryPageShell 原生滚动区')
  assert.doesNotMatch(settings, /!important/, 'SettingsView 不应保留历史 !important')
  assert.doesNotMatch(settings, /\.settings-tab-bar\b/, 'SettingsView 不应残留已废弃的 .settings-tab-bar 选择器')
  assert.match(
    settings,
    /@media\s*\(max-width:\s*760px\)\s*\{[\s\S]*?\.settings-search-box\s*\{\s*width:\s*160px;\s*\}/,
    'SettingsView 窄屏媒体查询应直接作用于 .settings-search-box 缩窄搜索框'
  )

  const story = readRepo('src/domains/story/StoryView.vue')
  assert.match(story, /<PrimaryPageShell[^>]*scroll="locked"/, 'StoryView 应使用锁高模式防止双滚动条')

  const localizationSettings = readRepo('src/domains/settings/GameLocalizationSettings.vue')
  assert.doesNotMatch(localizationSettings, /max-width:\s*1000px/, 'GameLocalizationSettings 不应使用 1000px 截断宽度')
  assert.doesNotMatch(localizationSettings, /<h3\b/, 'GameLocalizationSettings 不应保留重复的 h3 顶标题')

  const faustus = readRepo('src/domains/faustus/FaustusView.vue')
  const faustusToolbarMatch = faustus.match(/<template #toolbar>([\s\S]*?)<\/template>/)
  assert.ok(faustusToolbarMatch, 'FaustusView 应保留 #toolbar 顶栏插槽')
  assert.doesNotMatch(faustusToolbarMatch[1], /基础配置|价格分段/, 'FaustusView 顶栏不应再包含冗余的「基础配置」「价格分段」跳转按钮')
  assert.doesNotMatch(faustus, /setScrollTop|scrollIntoView|scroll-margin-top/, 'FaustusView 不应残留顶栏跳转按钮相关的滚动代码与样式')
  assert.match(faustusToolbarMatch[1], /开始执行/, 'FaustusView 顶栏应保留「开始执行」核心按钮')
})

test('第一、二批组件与样式游离修复回归护栏', () => {
  // 1. 孤立废弃文件已删除
  assert.equal(existsSync(new URL('../src/domains/sanctum/SanctumCalibration.vue', import.meta.url)), false)

  // 2. 未定义 CSS Token 已全部清除
  const undefinedVars = [
    '--bg-card',
    '--border-color',
    '--surface-subtle',
    '--border-subtle',
    '--accent-primary',
    '--text-muted',
    '--surface-card',
    '--el-bg-color-soft'
  ]
  const checkedFiles = [
    'src/domains/story/StoryView.vue',
    'src/domains/settings/configTransfer/ConfigTransferCard.vue',
    'src/domains/pobExport/PobLauncherPanel.vue',
    'src/domains/regex/MapRegexPanel.vue',
    'src/styles/element-override.less'
  ]
  for (const relPath of checkedFiles) {
    const content = readRepo(relPath)
    for (const token of undefinedVars) {
      assert.doesNotMatch(content, new RegExp(`var\\(${token}\\b`), `${relPath} 不应存在未定义变量 ${token}`)
    }
  }

  // 3. 圣所整域已清除全部原生 <details>
  const sanctumFiles = [
    'src/domains/sanctum/SanctumView.vue',
    'src/domains/sanctum/SanctumLiveCalibration.vue',
    'src/domains/sanctum/SanctumCalibrationCollection.vue',
    'src/domains/sanctum/SanctumEffectReview.vue',
    'src/domains/sanctum/SanctumEffectRules.vue',
    'src/domains/sanctum/SanctumStrategy.vue',
    'src/domains/sanctum/SanctumRunObservation.vue'
  ]
  for (const relPath of sanctumFiles) {
    assert.doesNotMatch(readRepo(relPath), /<details\b/, `${relPath} 应已将原生 <details> 收敛为 el-collapse`)
  }

  // 4. TitleBar 窗口控制按钮统一语义且无内联 svg
  const titleBar = readRepo('src/components/Layout/TitleBar.vue')
  assert.doesNotMatch(titleBar, /<svg\b/, 'TitleBar 不应再手写内联 svg')
  assert.doesNotMatch(titleBar, /<div[^>]*class="[^"]*control-btn/, 'TitleBar 窗口控制按钮应统一为 <button>')

  // 5. mainRuntime 关闭弹窗改用 ElCheckbox
  const mainRuntime = readRepo('src/startup/mainRuntime.js')
  assert.match(mainRuntime, /ElCheckbox/, 'mainRuntime 关闭弹窗应使用 ElCheckbox')
  assert.doesNotMatch(mainRuntime, /h\('input',\s*\{\s*type:\s*'checkbox'/, 'mainRuntime 不应使用原生 input checkbox')

  // 6. 已废弃 el-radio label 属性全部升级为 value
  const radioFiles = [
    'src/domains/combat/CombatView.vue',
    'src/domains/combat/MapMechanicRollerTab.vue',
    'src/domains/settings/panels/GeneralSettingsPanel.vue',
    'src/domains/story/StoryView.vue'
  ]
  for (const relPath of radioFiles) {
    const content = readRepo(relPath)
    assert.doesNotMatch(content, /<el-radio(?:-button)?\b[^>]*\slabel=/, `${relPath} 不应继续使用已废弃的 el-radio label 属性`)
  }
})

test('制作通用页可收起开关卡片: 标题行仅在展开有后续内容时保留下边距', async (t) => {
  const collapsibleModules = [
    'src/domains/items/components/ModuleEldritch.vue',
    'src/domains/items/components/ModuleTwo.vue'
  ]
  const server = await withViteServer(t)

  for (const relPath of collapsibleModules) {
    const source = readRepo(relPath)
    assert.match(
      source,
      /\.top-row:not\(:last-child\)\s*\{\s*margin-bottom:\s*var\(--spacing-md\);\s*\}/,
      `${relPath} 的 .top-row 应仅在非 :last-child（展开态）时设置 margin-bottom`
    )
    assert.doesNotMatch(
      source,
      /\.top-row\s*\{[^}]*margin-bottom\s*:/,
      `${relPath} 的 .top-row 不应无条件设置 margin-bottom，避免收起态底部留白过大`
    )
    const transformed = await server.transformRequest(`/${relPath}`)
    assert.ok(transformed?.code, `${relPath} Vite 转换应成功`)
  }
})

test('页面级帮助按钮全站统一: 右下角固定悬浮基准样式且无页面级覆写', async (t) => {
  const drawer = readRepo('src/domains/help/PageHelpDrawer.vue')
  assert.match(drawer, /class="page-help-fab"/)
  assert.match(drawer, /type="primary"/)
  assert.match(drawer, /aria-label="打开本页帮助"/)
  assert.match(drawer, /<el-icon><QuestionFilled \/><\/el-icon>/)
  assert.doesNotMatch(drawer, /\bcircle\b/, '基准样式应显式使用 6px 圆角方形，避免 circle 属性与全局按钮圆角覆写产生语义冲突')
  assert.match(
    drawer,
    /\.page-help-fab\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?right:\s*22px;[\s\S]*?bottom:\s*22px;[\s\S]*?z-index:\s*100;[\s\S]*?width:\s*40px;[\s\S]*?height:\s*40px;[\s\S]*?padding:\s*0;[\s\S]*?border-radius:\s*var\(--border-radius-sm,\s*6px\);[\s\S]*?box-shadow:\s*var\(--el-box-shadow-light\);/,
    'PageHelpDrawer 应锁定右下角 40x40 固定悬浮基准样式'
  )

  const shell = readRepo('src/components/Layout/PrimaryPageShell.vue')
  assert.match(shell, /'primary-page--has-help':\s*Boolean\(resolvedHelpTopics && resolvedHelpTopics\.length\)/)

  const commonLess = readRepo('src/styles/common.less')
  assert.doesNotMatch(commonLess, /\.page-help-fab\b/, 'common.less 不应再将部分页面的 .page-help-fab 覆写到顶栏或改小尺寸')
  assert.doesNotMatch(commonLess, /padding-right:\s*62px/, 'common.less 不应残留为顶栏帮助按钮预留的 padding-right: 62px')
  assert.match(
    commonLess,
    /\.primary-page--has-help\s*>\s*\.primary-page__scroll\s*>\s*\.primary-page__content\s*\{\s*padding-bottom:\s*76px;\s*\}/,
    '带帮助按钮的可滚动页面应统一在底部预留 76px 安全留白，防止滚动到底部时右侧末行控件被悬浮按钮遮挡'
  )

  for (const relPath of PRIMARY_ROUTE_VIEWS) {
    const content = readRepo(relPath)
    assert.doesNotMatch(content, /\.page-help-fab\b/, `${relPath} 不应覆盖公共 .page-help-fab 样式`)
    assert.doesNotMatch(content, /<PageHelpDrawer\b/, `${relPath} 应统一通过 PrimaryPageShell 挂载帮助抽屉，避免重复页面级帮助入口`)
  }

  // 锁高页（剧情）与窄屏设置页保留底部防遮挡缓冲
  const story = readRepo('src/domains/story/StoryView.vue')
  assert.match(story, /\.skills-panel\s*:deep\(\.el-card__body\)\s*\{[^}]*padding-bottom:\s*68px;/)
  assert.match(story, /\.story-page\s*:deep\(\.primary-page__body\)\s*\{[^}]*padding-bottom:\s*76px;/)
  const settings = readRepo('src/domains/settings/SettingsView.vue')
  assert.match(settings, /\.settings-content\s*\{\s*padding:\s*15px 15px 76px;\s*\}/)

  // 局部字段说明 Tooltip 问号应完整保留，不与页面级帮助按钮混淆
  const bag = readRepo('src/domains/bag/BagView.vue')
  assert.match(bag, /aria-label="仓库自动取件说明"/)
  assert.match(bag, /aria-label="君锋镇取出高亮说明"/)

  const server = await withViteServer(t)
  const transformed = await server.transformRequest('/src/domains/help/PageHelpDrawer.vue')
  assert.ok(transformed?.code, 'PageHelpDrawer.vue Vite 转换应成功')
})
