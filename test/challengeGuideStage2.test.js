import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPinia, setActivePinia } from 'pinia'

import { buildAtlasGraph } from '../src/utils/atlasTree/index.js'
import { parseChallengeProfileHtml } from '../shared/challengeProfileParser.js'
import { useAtlasTreeStore } from '../src/stores/atlasTree.js'
import {
  CHALLENGES_STORAGE_KEY,
  PREFERENCE_MECHANIC_GROUPS,
  useChallengesStore
} from '../src/stores/challenges.js'
import {
  CHALLENGE_CONSUMABLE_ICONS,
  CHALLENGE_THREAD_ICONS,
  resolveConsumableIcon,
  resolveThreadIcon
} from '../src/domains/challenges/threadIcons.js'
import { FEATURE_CATALOG } from '../src/features/featureCatalog.js'
import {
  SERVER_FEATURES,
  featureAvailability,
  serverContext
} from '../shared/serverMode.js'
import { serverChannelFailure } from '../electron/modules/app/serverIpcPolicy.js'
import { MODULE_TOPICS } from '../src/domains/help/helpContent.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

const ATLAS_SNAPSHOT = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/atlas-tree-3.30.json'), 'utf8')
)
const ATLAS_GRAPH = buildAtlasGraph(ATLAS_SNAPSHOT)
const CATALOG = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenges-3.30.json'), 'utf8')
)
const RULES = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'src/assets/data/challenge-rules-3.30.json'), 'utf8')
)

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
    dump: () => Object.fromEntries(map.entries())
  }
}

function createSampleSyncedPayload() {
  const completedIds = [1, 2, 3, 4, 5, 6, 7, 10, 11, 14, 15, 16, 17, 18, 20, 21]
  const challenges = {}
  for (const ch of CATALOG.challenges) {
    const done = completedIds.includes(ch.index)
    challenges[String(ch.index)] = {
      completed: done,
      current: done ? ch.requiredCount : 0,
      target: ch.requiredCount
    }
  }
  challenges['9'] = { completed: false, current: 2, target: 4 }
  challenges['33'] = { completed: false, current: 132, target: 150 }

  return {
    ok: true,
    syncedAt: '2026-04-20T10:30:00.000Z',
    accountName: 'TestExile#1234',
    season: { value: '暗影女巫会', label: '暗影女巫会' },
    completedCount: 16,
    totalCount: 40,
    atlasPoints: 132,
    synced: {
      challenges,
      subItems: {
        '9.9': { completed: false, current: 95, target: 100 },
        '9.5': { completed: false, current: 25, target: 30 },
        '9.1': { completed: true, current: 100, target: 100 },
        '9.2': { completed: true, current: 30, target: 30 },
        '33.1': { completed: false, current: 132, target: 150 }
      },
      atlasPoints: 132
    }
  }
}

test('导航、路由、双服门控、IPC 策略与页面帮助完整接入', () => {
  const feature = FEATURE_CATALOG.find((f) => f.id === 'challenges')
  assert.ok(feature, 'FEATURE_CATALOG 应包含 challenges 一级模块')
  assert.equal(feature.route, '/challenges')
  assert.equal(feature.label, '挑战')
  assert.equal(feature.icon, 'Trophy')
  assert.ok(FEATURE_CATALOG.some((f) => f.id === 'challenges'))

  assert.equal(SERVER_FEATURES.challenges, '赛季挑战')
  assert.equal(featureAvailability('cn', 'challenges').available, true)
  assert.equal(featureAvailability('international', 'challenges').available, true)

  const cnCtx = serverContext('cn')
  const intlCtx = serverContext('international')
  assert.equal(serverChannelFailure(cnCtx, 'challenges:sync', false), null)
  assert.equal(serverChannelFailure(intlCtx, 'challenges:sync', false), null)
  assert.equal(serverChannelFailure(cnCtx, 'challenges:sync', true)?.code, 'SERVER_SWITCHING')
  assert.equal(serverChannelFailure(intlCtx, 'atlas-tree-overlay:open', false), null)

  const routerCode = fs.readFileSync(path.join(ROOT_DIR, 'src/router/index.js'), 'utf8')
  const loadersCode = fs.readFileSync(path.join(ROOT_DIR, 'src/router/pageLoaders.js'), 'utf8')
  assert.match(routerCode, /path:\s*'\/challenges'/)
  assert.match(loadersCode, /ChallengesView\.vue/)

  const helpTopic = MODULE_TOPICS.find((t) => t.id === 'module-challenges')
  assert.ok(helpTopic, 'helpContent 应注册 module-challenges 帮助主题')
  assert.ok(Array.isArray(helpTopic.module?.steps) && helpTopic.module.steps.length >= 3)
})

test('离线真实丝线与耗材图标完整存在且映射有效', () => {
  const threadIds = [
    'expedition', 'abyss', 'breach', 'ritual', 'ultimatum',
    'legion', 'blight', 'bestiary', 'betrayal', 'incursion'
  ]
  for (const id of threadIds) {
    const href = resolveThreadIcon(id)
    assert.ok(href.endsWith('.webp'), `丝线 ${id} 应解析为离线 webp 图标`)
    const filePath = fileURLToPath(href)
    assert.ok(fs.existsSync(filePath), `丝线图标文件缺失: ${filePath}`)
    assert.ok(fs.statSync(filePath).size > 500, `丝线图标文件过小异常: ${filePath}`)
  }
  assert.equal(Object.keys(CHALLENGE_THREAD_ICONS).length, 10)
  assert.ok(Object.keys(CHALLENGE_CONSUMABLE_ICONS).length >= 5)
  for (const [id, href] of Object.entries(CHALLENGE_CONSUMABLE_ICONS)) {
    const resolved = resolveConsumableIcon(id)
    assert.equal(resolved, href)
    const filePath = fileURLToPath(href)
    assert.ok(fs.existsSync(filePath), `耗材图标文件缺失: ${filePath}`)
  }
})

test('挑战页 Vue 组件严格遵守设计红线：无原生表单控件、使用 PrimaryPageShell 与帮助按钮', () => {
  const challengesDir = path.join(ROOT_DIR, 'src/domains/challenges')
  const vueFiles = [
    path.join(challengesDir, 'ChallengesView.vue'),
    path.join(challengesDir, 'components/ChallengeBoardGroup.vue'),
    path.join(challengesDir, 'components/ChallengePreferencePopover.vue'),
    path.join(challengesDir, 'components/ChallengeProgressList.vue'),
    path.join(challengesDir, 'components/ChallengeQuickStepList.vue'),
    path.join(challengesDir, 'components/ChallengeWaveCard.vue')
  ]

  for (const file of vueFiles) {
    const content = fs.readFileSync(file, 'utf8')
    assert.doesNotMatch(content, /<select[\s>]/i, `${path.basename(file)} 禁止使用原生 <select>`)
    assert.doesNotMatch(
      content,
      /<input[^>]+type=["']checkbox["']/i,
      `${path.basename(file)} 禁止使用原生 checkbox`
    )
    assert.doesNotMatch(content, /预设槽/, `${path.basename(file)} 禁止假设玩家多预设槽`)
  }

  const mainView = fs.readFileSync(path.join(challengesDir, 'ChallengesView.vue'), 'utf8')
  assert.match(mainView, /<PrimaryPageShell/)
  assert.match(mainView, /help-page-id="challenges"/)
  assert.match(mainView, /guide-summary__respec/, 'ChallengesView 顶部摘要应展示预计总洗点数')
  assert.match(mainView, /boardGroupCount/, 'ChallengesView 顶部摘要应展示异界天赋方案组数')
  assert.match(mainView, /mappingWaveCount/, 'ChallengesView 顶部摘要应拆分展示刷图波次数')
  assert.match(mainView, /targetedWaveCount/, 'ChallengesView 顶部摘要应拆分展示特定地图/首领组数')
  assert.match(mainView, /handleReplanOrder/, 'ChallengesView 工具栏应提供轻量手动重排顺序入口')
  assert.match(mainView, /<ChallengeBoardGroup/, 'ChallengesView 应按异界天赋方案组渲染刷图波次')

  const boardGroupSrc = fs.readFileSync(path.join(challengesDir, 'components/ChallengeBoardGroup.vue'), 'utf8')
  assert.match(boardGroupSrc, /波共用·0 洗点/, 'ChallengeBoardGroup 应展示紧凑同盘 0 洗点提示')
  assert.match(boardGroupSrc, /较上套洗/, 'ChallengeBoardGroup 应展示紧凑相邻方案组洗点数')
  assert.match(boardGroupSrc, /app-light-theme/, 'ChallengeBoardGroup 应适配浅色主题配色')

  const waveCardSrc = fs.readFileSync(path.join(challengesDir, 'components/ChallengeWaveCard.vue'), 'utf8')
  assert.match(waveCardSrc, /wave-card--targeted/, 'ChallengeWaveCard 应对特定地图/首领卡片提供独立样式修饰类')
  assert.match(waveCardSrc, /wave-card__kind-tag--targeted/, 'ChallengeWaveCard 应展示特定地图/首领分类标识')
  assert.match(waveCardSrc, /无需改异界盘/, 'ChallengeWaveCard 应对特定地图/首领展示无需改异界盘提示')
  assert.match(waveCardSrc, /wave-atlas__respec/, 'ChallengeWaveCard 应在独立波次异界盘栏展示较上波洗点提示')
  assert.match(waveCardSrc, /class="wave-setup"/, 'ChallengeWaveCard 应渲染干净横排准备区')
  assert.match(waveCardSrc, /class="wave-prereq"/, 'ChallengeWaveCard 应渲染高亮条件与动作容器')
  assert.match(waveCardSrc, /class="wave-prereq__chips"/, 'ChallengeWaveCard 应以胶囊结构渲染硬性前置条件')
  assert.match(waveCardSrc, /class="wave-prereq__note"/, 'ChallengeWaveCard 应渲染去重后的核心前置动作要点')
  assert.match(waveCardSrc, /class="wave-actions"/, 'ChallengeWaveCard 应渲染紧凑短语动作条')
  assert.match(waveCardSrc, /class="wave-action-phrase"/, 'ChallengeWaveCard 每个动作短语应支持独立悬停提示')
  assert.match(waveCardSrc, /popper-class="wave-detail-tooltip"/, 'ChallengeWaveCard 丝线/耗材/动作短语应展示结构化悬停详情')
  assert.match(waveCardSrc, /html\.app-light-theme\s+\.wave-detail-tooltip/, 'ChallengeWaveCard 悬停详情浮层应适配浅色主题高对比度配色')
  assert.doesNotMatch(waveCardSrc, /准备什么|打什么图|怎么去打/, 'ChallengeWaveCard 不得再硬写「准备什么/打什么图/怎么去打」三个字面标题')
  assert.doesNotMatch(waveCardSrc, /class="exec-ref"/, 'ChallengeWaveCard 不得在顶部丝线/耗材或动作右侧输出明面 #编号 尾巴')
  assert.match(waveCardSrc, /app-light-theme/, 'ChallengeWaveCard 进图前提条应适配浅色主题高对比度配色')
  assert.match(
    waveCardSrc,
    /<el-tooltip[\s\S]*?:disabled="!target\.description"[\s\S]*?target\.description[\s\S]*?wave-target-group__name/,
    'ChallengeWaveCard 应精简行内冗长官方说明并通过标题悬停展示 target.description'
  )
  assert.match(
    waveCardSrc,
    /<el-tooltip[\s\S]*?:disabled="!target\.description"[\s\S]*?wave-synergy-item__text/,
    'ChallengeWaveCard 应为底部顺带推进项补充 el-tooltip 显示简介'
  )
  assert.match(
    waveCardSrc,
    /<el-tooltip[\s\S]*?:disabled="synergyTargets\.length === 0"[\s\S]*?:content="mapsTooltipText"[\s\S]*?wave-card__maps/,
    'ChallengeWaveCard 应在存在顺带推进项时为顶部约 X 图胶囊补充 el-tooltip 提示主攻估算口径'
  )

  const quickStepSrc = fs.readFileSync(path.join(challengesDir, 'components/ChallengeQuickStepList.vue'), 'utf8')
  assert.match(quickStepSrc, /class="quick-target-group__desc"/, 'ChallengeQuickStepList 应渲染挑战简介')
  assert.match(quickStepSrc, /\{\{\s*step\.description\s*\}\}/, 'ChallengeQuickStepList 应直接展示 step.description')
  assert.match(quickStepSrc, /class="quick-subitems"/, 'ChallengeQuickStepList 应对齐波次卡片渲染分子项列表')
  assert.match(quickStepSrc, /class="quick-subitem__tip"/, 'ChallengeQuickStepList 应独立渲染子项级提示')
  assert.match(quickStepSrc, /emit\('toggle-sub'/, 'ChallengeQuickStepList 勾选子项应触发 toggle-sub 事件')
  assert.match(mainView, /<ChallengeQuickStepList[\s\S]*?@toggle-sub=/, 'ChallengesView 应向 ChallengeQuickStepList 传递 toggle-sub 事件监听')

  const marketPanelSrc = fs.readFileSync(path.join(challengesDir, 'components/ChallengeMarketResultPanel.vue'), 'utf8')
  assert.match(marketPanelSrc, /function handleRetryOrResume\(\)[\s\S]*?forceRefresh:\s*false/, 'ChallengeMarketResultPanel 继续/重试应传 forceRefresh: false')
  assert.match(marketPanelSrc, /function handleRefresh\(\)[\s\S]*?forceRefresh:\s*true/, 'ChallengeMarketResultPanel 刷新按钮应传 forceRefresh: true')
  assert.match(marketPanelSrc, /继续 \(\$\{retryCountdownSec\.value\}s\)/, 'ChallengeMarketResultPanel 限流倒计时应显示「继续 (Xs)」')
  assert.match(marketPanelSrc, /:disabled="retryCountdownSec > 0"/, 'ChallengeMarketResultPanel 倒计时期间应禁用继续按钮')
  assert.match(marketPanelSrc, /retryAvailableAt/, 'ChallengeMarketResultPanel 应基于 retryAvailableAt 驱动倒计时')
  assert.match(marketPanelSrc, /clearInterval/, 'ChallengeMarketResultPanel 应正确清理倒计时定时器')
})

test('AtlasTree Store applyExternalPlan：载入波次联合天赋盘与丝线配套，且撤销栈与已有方案零回归', async () => {
  setActivePinia(createPinia())
  const storage = createMemoryStorage()
  const atlasStore = useAtlasTreeStore()
  await atlasStore.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: storage,
    skipAutoMarketLoad: true
  })

  // 注入模拟行情
  atlasStore.variantMarket = {
    loading: false,
    ready: true,
    error: '',
    source: 'test',
    fetchedAt: '2026-04-20T10:00:00.000Z',
    league: '暗影女巫会',
    divineChaos: 180,
    itemPrices: {
      '狩猎丝线': 1.5,
      '裂隙丝线': 2.0,
      '深渊丝线': 1.0
    }
  }

  const initialPlanId = atlasStore.activePlanId
  const initialAllocated = [...atlasStore.allocatedNodeIds]
  const initialPlanCount = atlasStore.plans.length

  const challengesStore = useChallengesStore()
  await challengesStore.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  const threadWave = challengesStore.waves.find((w) => w.atlasPlan?.allocatedNodeIds?.length > 10)
  assert.ok(threadWave, '应至少存在一个带联合异界天赋盘的刷图波次')

  const res = await challengesStore.loadWaveIntoAtlasTree(threadWave)
  assert.equal(res.ok, true)
  assert.equal(atlasStore.mode, 'manual')
  assert.equal(atlasStore.plans.length, initialPlanCount + 1, '应新建外部挑战方案而不覆盖原有方案')
  assert.ok(atlasStore.plans.some((p) => p.id === initialPlanId), '原有方案必须保留')
  assert.equal(atlasStore.usedPoints, threadWave.atlasPlan.usedPoints)
  assert.ok(atlasStore.externalPlanSource.includes('挑战跟跑'))

  // mapSetup 应采用波次自定义配套
  assert.ok(atlasStore.mapSetup, '外部方案应解析出刷图丝线配套')
  if ((threadWave.mapSetup?.threads || []).length > 0) {
    assert.equal(atlasStore.mapSetup.threads.length, threadWave.mapSetup.threads.length)
  }

  // 再次载入另一波次应复用外部方案槽位而非无限增殖
  const anotherWave = challengesStore.waves.find(
    (w) => w.id !== threadWave.id && w.atlasPlan?.allocatedNodeIds?.length > 10
  )
  if (anotherWave) {
    await challengesStore.loadWaveIntoAtlasTree(anotherWave)
    assert.equal(atlasStore.plans.length, initialPlanCount + 1)
  }

  // 撤销应能恢复先前盘面
  assert.ok(atlasStore.undoStack.length > 0)
  atlasStore.undo()
  assert.ok(atlasStore.allocatedNodeIds.length > 0)
  assert.ok(initialAllocated.length > 0)
})

test('Challenges Store：双服同步、#33 点数自动提取、手动勾选即时重算、排除玩法与持久化还原', async () => {
  setActivePinia(createPinia())
  const challengeStorage = createMemoryStorage()
  const atlasStorage = createMemoryStorage()
  const atlasStore = useAtlasTreeStore()
  await atlasStore.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: atlasStorage,
    skipAutoMarketLoad: true
  })
  atlasStore.variantMarket = {
    loading: false,
    ready: true,
    error: '',
    source: 'test',
    fetchedAt: '2026-04-20T10:00:00.000Z',
    league: '暗影女巫会',
    divineChaos: 180,
    itemPrices: {
      '狩猎丝线': 1.5,
      '裂隙丝线': 2.0,
      '深渊丝线': 1.0,
      '军团丝线': 2.5
    }
  }

  const store = useChallengesStore()
  await store.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: challengeStorage,
    skipAutoMarketLoad: true
  })

  // 1. 初始状态：40 项未完成，默认 150 点
  assert.equal(store.summary.totalChallenges, 40)
  assert.equal(store.summary.completedChallenges, 0)
  assert.equal(store.effectiveAtlasBudget, 150)
  assert.ok(store.waves.length >= 2)
  assert.ok(PREFERENCE_MECHANIC_GROUPS.length === 3)
  const challengeByIndex = new Map(store.challenges.map((c) => [c.index, c]))
  assert.ok(
    store.quickSteps.every((s) => s.description === challengeByIndex.get(s.challengeIndex)?.descCn),
    'Store quickSteps 应透出与左侧挑战同源的 description'
  )
  assert.ok(
    store.waves.every((w) => w.targets.every((t) => t.description === challengeByIndex.get(t.challengeIndex)?.descCn)),
    'Store waves.targets（含主推进与顺带推进项）应透出与左侧挑战同源的 description'
  )

  // 2. 同步失败（未登录 / 用户取消 / 通用错误）状态机
  const notLogged = await store.syncFromOfficial({
    syncImpl: async () => ({ ok: false, code: 'NOT_LOGGED_IN', message: '请先登录官网' })
  })
  assert.equal(notLogged.ok, false)
  assert.equal(store.needsLoginPrompt, true)
  assert.match(store.syncError, /登录/)

  const cancelled = await store.syncFromOfficial({
    syncImpl: async () => ({ ok: false, code: 'CANCELLED', message: '已取消' })
  })
  assert.equal(cancelled.code, 'CANCELLED')
  assert.equal(store.needsLoginPrompt, false)
  assert.equal(store.syncError, '')

  // 3. 同步成功：16/40 + #33 132 点自动生效 + 精确子项计数
  const syncedPayload = createSampleSyncedPayload()
  const okRes = await store.syncFromOfficial({
    syncImpl: async () => syncedPayload
  })
  assert.equal(okRes.ok, true)
  assert.equal(store.summary.completedChallenges, 16)
  assert.equal(store.summary.remainingChallenges, 24)
  assert.equal(store.effectiveAtlasBudget, 132)
  assert.equal(store.summary.budgetSource, 'synced_challenge_33')

  const ch9 = store.challenges.find((c) => c.index === 9)
  const sub99 = ch9.subItems.find((s) => s.id === '9.9')
  assert.equal(sub99.current, 95)
  assert.equal(sub99.target, 100)

  // 4. 在波次内直接勾选该波次所有涉及的未完成项 -> 波次动态缩减或消失
  const targetWave = store.waves.find((w) => (w.targets || []).length > 0)
  assert.ok(targetWave)
  const beforeRemaining = store.summary.remainingChallenges
  for (const t of targetWave.targets) {
    store.toggleChallenge(t.challengeIndex, true)
  }
  assert.ok(store.summary.remainingChallenges < beforeRemaining)
  assert.ok(store.manualOverrideCount > 0)

  // 重置单个手动覆盖 & 全部重置回同步态
  store.resetChallengeOverride(targetWave.targets[0].challengeIndex)
  store.resetAllManualOverrides()
  assert.equal(store.manualOverrideCount, 0)
  assert.equal(store.summary.completedChallenges, 16)

  // 5. 子项勾选 & 重置子项覆盖
  store.toggleSubItem(9, '9.9', true)
  assert.equal(store.challenges.find((c) => c.index === 9).subItems.find((s) => s.id === '9.9').completed, true)
  assert.equal(store.challenges.find((c) => c.index === 9).subItems.find((s) => s.id === '9.9').hasManualOverride, true)
  store.resetSubItemOverride('9.9')
  assert.equal(store.challenges.find((c) => c.index === 9).subItems.find((s) => s.id === '9.9').completed, false)

  // 6. 玩法偏好：排除致命贪婪与深渊，锁定裂隙 -> 仅保存偏好不私自改盘；确认重排后生效且不含被排除丝线
  const lockedBeforePref = JSON.stringify(store.lockedPlan)
  store.setMechanicPreference('ultimatum', 'excluded')
  store.setMechanicPreference('abyss', 'excluded')
  store.setMechanicPreference('breach', 'preferred')
  assert.equal(store.getMechanicPreference('ultimatum'), 'excluded')
  assert.equal(store.getMechanicPreference('breach'), 'preferred')
  assert.equal(store.preferenceCount, 3)
  assert.equal(JSON.stringify(store.lockedPlan), lockedBeforePref, '修改玩法偏好不应自动改写已锁定方案')
  store.replanWaveOrder()
  assert.ok(
    store.waves.every((w) => !(w.mapSetup?.threads || []).some((t) => t.id === 'ultimatum')),
    '确认重排后，排除致命贪婪的推荐波次丝线不应再包含致命贪婪'
  )

  // 7. 自定义点数覆盖 & 还原（同样在显式重排后应用到天赋盘求解）
  store.setAtlasBudget(95)
  assert.equal(store.effectiveAtlasBudget, 95)
  assert.equal(store.summary.budgetSource, 'user')
  store.replanWaveOrder()
  assert.ok(
    store.waves.every((w) => !w.atlasPlan || w.atlasPlan.usedPoints <= 95),
    '95 点预算下显式重排后所有波次联合天赋盘点数不得超过 95'
  )
  store.resetAtlasBudget()
  assert.equal(store.effectiveAtlasBudget, 132)

  // 8. 持久化验证：新建 Pinia 实例可完整还原同步数据与玩法偏好
  assert.ok(challengeStorage.getItem(CHALLENGES_STORAGE_KEY))
  setActivePinia(createPinia())
  const freshAtlas = useAtlasTreeStore()
  await freshAtlas.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: atlasStorage,
    skipAutoMarketLoad: true
  })
  const restoredStore = useChallengesStore()
  await restoredStore.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: challengeStorage,
    skipAutoMarketLoad: true
  })
  assert.equal(restoredStore.summary.completedChallenges, 16)
  assert.equal(restoredStore.effectiveAtlasBudget, 132)
  assert.equal(restoredStore.getMechanicPreference('ultimatum'), 'excluded')
  assert.equal(restoredStore.getMechanicPreference('breach'), 'preferred')
})

test('Challenges Store 实机 16/40 回归: #6/#16 完成态保留、#33 136/150 对齐、手动取消与恢复同步态', async () => {
  setActivePinia(createPinia())
  const challengeStorage = createMemoryStorage()
  const atlasStorage = createMemoryStorage()
  const atlasStore = useAtlasTreeStore()
  await atlasStore.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: atlasStorage,
    skipAutoMarketLoad: true
  })

  const store = useChallengesStore()
  await store.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: challengeStorage,
    skipAutoMarketLoad: true
  })

  // 构造真实官网 16/40 HTML：#6/#16 无 .completion-detail、无 .items、无 incomplete；#33 为 incomplete + 136/150 + 无 .items
  const doneSet = new Set([1, 2, 3, 4, 5, 6, 7, 10, 11, 15, 16, 17, 19, 20, 22, 25])
  const blocks = CATALOG.challenges.map((ch) => {
    const done = doneSet.has(ch.index)
    const cls = done ? 'achievement' : 'achievement incomplete'
    if (ch.index === 6 || ch.index === 16) {
      return `<div class="${cls}"><h2>${ch.titleCn}</h2><div class="detail">${ch.descCn}</div></div>`
    }
    if (ch.index === 33) {
      return `<div class="${cls}"><h2>${ch.titleCn} <span class="completion-detail">136/150</span></h2><div class="detail">${ch.descCn}</div></div>`
    }
    const detail = `${done ? ch.requiredCount : 0}/${ch.requiredCount}`
    const subHtml = ch.subItems.length > 0
      ? `<div class="items"><ul>${ch.subItems.map((s) => `<li class="${done ? 'finished' : ''}">${s.textCn}</li>`).join('')}</ul></div>`
      : ''
    return `<div class="${cls}"><h2>${ch.titleCn} <span class="completion-detail">${detail}</span></h2>${subHtml}</div>`
  }).join('\n')
  const officialHtml = `<!doctype html><html><body><select name="season"><option value="巫会" selected>巫会</option></select><div class="achievement-list">${blocks}</div></body></html>`

  const parsed = parseChallengeProfileHtml(officialHtml, CATALOG)
  const syncRes = await store.syncFromOfficial({
    syncImpl: async () => ({
      ...parsed,
      syncedAt: '2026-12-29T12:00:00.000Z',
      accountName: 'RealPlayer#0001'
    })
  })

  assert.equal(syncRes.ok, true)
  assert.equal(store.summary.completedChallenges, 16)
  assert.equal(store.summary.remainingChallenges, 24)
  assert.equal(store.effectiveAtlasBudget, 136)

  // #6 与 #16 处于已完成态；同步进度原地标记完成态而不私自销毁已锁定波次，显式重排后移除已完成项
  const ch6 = store.challenges.find((c) => c.index === 6)
  const ch16 = store.challenges.find((c) => c.index === 16)
  assert.equal(ch6.completed, true)
  assert.equal(ch6.current, 1)
  assert.equal(ch6.target, 1)
  assert.equal(ch16.completed, true)
  assert.equal(ch16.current, 1)
  assert.equal(ch16.target, 1)
  assert.equal(store.quickSteps.some((s) => s.challengeIndex === 6 || s.challengeIndex === 16), false)
  const target16BeforeReplan = store.waves.flatMap((w) => w.targets).find((t) => t.challengeIndex === 16)
  assert.equal(target16BeforeReplan?.completed, true, '同步后已锁定波次内的 #16 应原地标为已完成')
  store.replanWaveOrder()
  assert.equal(
    store.waves.some((w) => w.targets.some((t) => t.challengeIndex === 6 || t.challengeIndex === 16)),
    false
  )

  // #33 异界圆满大项、子项与波次卡片全部统一 136/150、差 14、预计 7 图（< 75）
  const ch33 = store.challenges.find((c) => c.index === 33)
  assert.equal(ch33.completed, false)
  assert.equal(ch33.current, 136)
  assert.equal(ch33.target, 150)
  assert.equal(ch33.remaining, 14)
  assert.equal(ch33.subItems[0].current, 136)
  assert.equal(ch33.subItems[0].target, 150)
  assert.equal(ch33.subItems[0].remaining, 14)

  // 16/40 场景中守卫/起源者/传奇/梦魇/巅峰波次均在途，#33 被完全重叠吸收，不生成重复算图的 wave_cleanup_atlas_33
  assert.equal(store.waves.some((w) => w.id === 'wave_cleanup_atlas_33'), false)
  const guardianWave = store.waves.find((w) => w.id === 'wave_guardian_maven')
  assert.ok(guardianWave)
  assert.deepEqual(guardianWave.atlasOverlap?.mavenGroupIds, ['formed', 'twisted', 'elderslayers', 'forgotten'])
  assert.ok(store.summary.mappingWaveCount > 0)
  assert.ok(store.summary.targetedWaveCount > 0)
  assert.ok(store.summary.totalRespecPoints > 0 && store.summary.totalRespecPoints < 380)
  const target33InWave = guardianWave.targets.find((t) => t.challengeIndex === 33)
  assert.ok(target33InWave)
  assert.equal(target33InWave.current, 136)
  assert.equal(target33InWave.target, 150)
  assert.equal(target33InWave.remaining, 14)
  assert.equal(target33InWave.subItems[0].current, 136)
  assert.equal(target33InWave.subItems[0].remaining, 14)

  // 手动取消已完成的 #6/#16（手动覆盖优先）
  store.toggleChallenge(6, false)
  store.toggleChallenge(16, false)
  assert.equal(store.summary.completedChallenges, 14)
  assert.equal(store.manualOverrideCount, 2)
  assert.equal(store.challenges.find((c) => c.index === 6).completed, false)
  assert.equal(store.challenges.find((c) => c.index === 16).completed, false)
  assert.equal(store.quickSteps.some((s) => s.challengeIndex === 6), true)

  // 单子项 #33 手动勾选大项 / 取消子项联动一致，且一键恢复同步态后精确还原
  store.toggleChallenge(33, true)
  assert.equal(store.challenges.find((c) => c.index === 33).completed, true)
  assert.equal(store.challenges.find((c) => c.index === 33).current, 150)
  assert.equal(store.challenges.find((c) => c.index === 33).subItems[0].completed, true)
  assert.equal(store.waves.some((w) => Boolean(w.atlasOverlap)), false, '#33 完成后所有波次的 atlasOverlap 应立即清空')

  store.toggleSubItem(33, '33.1', false)
  assert.equal(store.challenges.find((c) => c.index === 33).completed, false)
  assert.equal(store.challenges.find((c) => c.index === 33).current, 136)
  assert.equal(store.challenges.find((c) => c.index === 33).subItems[0].current, 136)
  assert.deepEqual(
    store.waves.find((w) => w.id === 'wave_guardian_maven')?.atlasOverlap?.mavenGroupIds,
    ['formed', 'twisted', 'elderslayers', 'forgotten']
  )

  store.resetAllManualOverrides()
  assert.equal(store.manualOverrideCount, 0)
  assert.equal(store.summary.completedChallenges, 16)
  assert.equal(store.challenges.find((c) => c.index === 6).completed, true)
  assert.equal(store.challenges.find((c) => c.index === 16).completed, true)
  assert.equal(store.challenges.find((c) => c.index === 33).current, 136)

  // 波次进图前提文案去重校验：mapHint 不应再重复拼接 T16 稀有图 ≥100% 异界掉落 等硬门槛前缀
  for (const w of store.waves) {
    const hint = String(w.mapSetup?.mapHint || '')
    if ((w.mapSetup?.minAtlasDrops || 0) >= 100) {
      assert.doesNotMatch(
        hint,
        /≥\s*100%\s*异界掉落|100%\s*Atlas\s*Drops/i,
        `${w.id} 的 mapHint 不应重复书写异界掉落门槛: ${hint}`
      )
    }
    if (w.stageType === 'thread_combo' || w.stageType === 'guardian_maven') {
      assert.doesNotMatch(
        hint,
        /^T16\s*稀有|^Rare\s+T16/i,
        `${w.id} 的 mapHint 不应重复书写 T16 稀有图前缀: ${hint}`
      )
    }
  }
})

test('Challenges Store 随手速通分子项交互：#20/#25 透出未完成子项与子项级提示，勾选子项实时移除并收口大项', async () => {
  setActivePinia(createPinia())
  const atlasStore = useAtlasTreeStore()
  await atlasStore.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  const store = useChallengesStore()
  await store.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  await store.syncFromOfficial({
    syncImpl: async () => ({
      ok: true,
      syncedAt: '2026-12-29T18:00:00.000Z',
      accountName: 'QuickSubTester#0001',
      season: { value: '巫会', label: '巫会' },
      completedCount: 0,
      totalCount: 40,
      atlasPoints: 136,
      synced: {
        challenges: {
          '20': { completed: false, current: 1, target: 4 },
          '25': { completed: false, current: 1, target: 3 }
        },
        subItems: {
          '20.2': { completed: true, current: 1, target: 1 },
          '25.1': { completed: true, current: 20, target: 20 },
          '25.5': { completed: false, current: 1, target: 15 }
        },
        atlasPoints: 136
      }
    })
  })

  const q20 = store.quickSteps.find((s) => s.challengeIndex === 20)
  assert.ok(q20)
  assert.equal(q20.current, 1)
  assert.deepEqual(q20.subItems.map((s) => s.id), ['20.1', '20.3', '20.4'])
  assert.ok(q20.subItems.every((s) => Boolean(s.tip)))

  const q25 = store.quickSteps.find((s) => s.challengeIndex === 25)
  assert.ok(q25)
  assert.equal(q25.current, 1)
  assert.deepEqual(q25.subItems.map((s) => s.id), ['25.3', '25.5'])
  assert.equal(q25.subItems.find((s) => s.id === '25.5')?.remaining, 14)

  // 勾选 #20.1 后实时移出该子项，进度更新为 2/4
  store.toggleSubItem(20, '20.1', true)
  const q20Mid = store.quickSteps.find((s) => s.challengeIndex === 20)
  assert.equal(q20Mid.current, 2)
  assert.deepEqual(q20Mid.subItems.map((s) => s.id), ['20.3', '20.4'])

  // 勾完剩余 #20.3 与 #20.4 后，#20 大项收口并从 quickSteps 消失
  store.toggleSubItem(20, '20.3', true)
  store.toggleSubItem(20, '20.4', true)
  assert.equal(store.challenges.find((c) => c.index === 20)?.completed, true)
  assert.equal(store.quickSteps.some((s) => s.challengeIndex === 20), false)

  // 勾选 #25.3 与 #25.5 后满足 3/3，#25 大项收口并从 quickSteps 消失
  store.toggleSubItem(25, '25.3', true)
  assert.equal(store.quickSteps.find((s) => s.challengeIndex === 25)?.subItems.map((s) => s.id).join(','), '25.5')
  store.toggleSubItem(25, '25.5', true)
  assert.equal(store.challenges.find((c) => c.index === 25)?.completed, true)
  assert.equal(store.quickSteps.some((s) => s.challengeIndex === 25), false)
})

test('Challenges Store Item 671 回归：含 #12.2 波次抬升 T16 且点出 40754/4908、含 #40.5 波次点出 13833', async () => {
  setActivePinia(createPinia())
  const atlasStore = useAtlasTreeStore()
  await atlasStore.ensureLoaded({
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  const store = useChallengesStore()
  await store.ensureLoaded({
    catalogOverride: CATALOG,
    rulesOverride: RULES,
    graphOverride: ATLAS_GRAPH,
    storageOverride: createMemoryStorage(),
    skipAutoMarketLoad: true
  })

  const assertStoreWaves = (label, budget) => {
    const wave122 = store.waves.find((w) =>
      w.targets.some((t) => t.challengeIndex === 12 && t.subItems.some((s) => s.id === '12.2'))
    )
    assert.ok(wave122, `${label}: Store 应生成含 #12.2 的波次`)
    assert.equal(wave122.mapSetup.minTier, 16, `${label}: Store 含 #12.2 波次必须显示 T16+`)
    assert.ok(wave122.atlasPlan.usedPoints <= budget)
    assert.ok(wave122.atlasPlan.allocatedNodeIds.includes('40754'), `${label}: 必点 40754`)
    assert.ok(wave122.atlasPlan.allocatedNodeIds.includes('4908'), `${label}: 必点 4908`)

    const waves405 = store.waves.filter((w) =>
      w.targets.some((t) => t.challengeIndex === 40 && t.subItems.some((s) => s.id === '40.5'))
    )
    assert.ok(waves405.length >= 1)
    for (const w of waves405) {
      assert.ok(w.atlasPlan.allocatedNodeIds.includes('13833'), `${label} ${w.id}: 必点 13833`)
    }
  }

  // 0/40 @150
  assertStoreWaves('0/40@150', 150)

  // 16/40 @132：同步进度严禁私自改写已锁定的 150 点天赋盘，显式重排后按 132 点预算重算并保持核心节点
  const lockedNodesBefore132 = store.boardGroups.map((g) => [...g.atlasPlan.allocatedNodeIds])
  await store.syncFromOfficial({ syncImpl: async () => createSampleSyncedPayload() })
  assert.equal(store.effectiveAtlasBudget, 132)
  assert.deepEqual(
    store.boardGroups.map((g) => g.atlasPlan.allocatedNodeIds),
    lockedNodesBefore132,
    '同步点数变化绝不可私自改写已锁定天赋盘'
  )
  store.replanWaveOrder()
  assertStoreWaves('16/40@132', 132)
})

test('前端方案 A 组件契约校验：右栏顶部 summary 总览条 + 波次内嵌 embedded 过滤模式且无重复 5 类头', () => {
  const viewSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/domains/challenges/ChallengesView.vue'), 'utf8')
  const waveCardSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/domains/challenges/components/ChallengeWaveCard.vue'), 'utf8')
  const atlasPanelSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/domains/challenges/components/ChallengeAtlasProgressPanel.vue'), 'utf8')

  // ChallengesView 在右栏顶部渲染 mode="summary" + scope="top-summary"
  assert.match(viewSrc, /<ChallengeAtlasProgressPanel[\s\S]*mode="summary"[\s\S]*scope="top-summary"/)
  assert.match(viewSrc, /showAtlasSummaryBar/)

  // ChallengeWaveCard 仅在波次内使用 mode="embedded" + filter-group-ids，不再对 target.challengeIndex === 33 渲染全量头
  assert.match(waveCardSrc, /<ChallengeAtlasProgressPanel[\s\S]*mode="embedded"[\s\S]*:filter-group-ids="overlapMavenGroups"/)
  assert.doesNotMatch(waveCardSrc, /v-if="target\.challengeIndex === 33"/)

  // ChallengeAtlasProgressPanel 在 embedded 模式下跳过顶部 5 大类与刷新栏
  assert.match(atlasPanelSrc, /v-if="!isEmbeddedMode"\s+class="atlas-bar"/)
  assert.match(atlasPanelSrc, /filterGroupIds/)
})
