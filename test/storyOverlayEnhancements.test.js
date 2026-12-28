import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createPinia, setActivePinia } from 'pinia'
import { createServer as createViteServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { load } from 'cheerio'
import {
  DEFAULT_STORY_OVERLAY_CURRENT_STEP_ONLY,
  normalizeStoryOverlayCurrentStepOnly
} from '../src/domains/settings/storySkillSettings.js'
import { STORY_STEP_TOKEN_TYPES, tokenizeStoryStep } from '../src/utils/storyStepTokens.js'
import {
  STORY_CONTEXT_STORAGE_KEY,
  buildStorySnapshot,
  createDefaultStoryData,
  normalizePurchasedSkillKey,
  normalizePurchasedSkillsByPresetId,
  readStoryData,
  writeStoryData
} from '../src/utils/storyGuide.js'
import {
  isPointInStoryInteractiveRects,
  normalizeStoryInteractiveRects,
  storyInteractiveRectsEqual
} from '../electron/modules/window/storyGrip.js'
import { createStoryOverlayController } from '../electron/modules/window/storyOverlay.js'
import { createStoryOverlayGeometryReporter } from '../src/domains/story/storyOverlayGeometry.js'

const readRepo = (relPath) => readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8')

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)) },
    removeItem: key => { map.delete(key) },
    clear: () => { map.clear() },
    get length() { return map.size },
    key: index => [...map.keys()][index] ?? null
  }
}

function withStorage(t, initial = {}) {
  const storage = createMemoryStorage(initial)
  const prev = globalThis.localStorage
  globalThis.localStorage = storage
  t.after(() => {
    if (prev === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prev
  })
  return storage
}

async function withViteServer(t) {
  const server = await createViteServer({
    configFile: false,
    plugins: [vue()],
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(() => server.close())
  return server
}

test('1. 「只显示当前步骤」设置默认值、规范化、UI 位置与持久化校验', () => {
  assert.equal(DEFAULT_STORY_OVERLAY_CURRENT_STEP_ONLY, false)
  assert.equal(normalizeStoryOverlayCurrentStepOnly(undefined), false)
  assert.equal(normalizeStoryOverlayCurrentStepOnly('true'), false)
  assert.equal(normalizeStoryOverlayCurrentStepOnly(true), true)
  assert.equal(normalizeStoryOverlayCurrentStepOnly(false), false)

  const storyView = readRepo('src/domains/story/StoryView.vue')
  const routeHeader = storyView.slice(
    storyView.indexOf('class="module-title-row story-module-title"'),
    storyView.indexOf('<div class="story-guide-layout">')
  )
  assert.match(routeHeader, /只显示当前步骤[\s\S]*进图自动跳步[\s\S]*浮窗显示/)
  assert.match(routeHeader, /settings\.storyOverlayCurrentStepOnly/)
  assert.match(routeHeader, /settings\.updateStoryOverlayCurrentStepOnly/)

  const settingsStore = readRepo('src/domains/settings/settingsStore.js')
  assert.match(settingsStore, /storyOverlayCurrentStepOnly: storyOverlayCurrentStepOnly\.value/)
  assert.match(settingsStore, /storyOverlayCurrentStepOnly\.value = normalizeStoryOverlayCurrentStepOnly\(data\.storyOverlayCurrentStepOnly\)/)
  assert.match(settingsStore, /storyOverlayCurrentStepOnly\.value = DEFAULT_STORY_OVERLAY_CURRENT_STEP_ONLY/)

  const overlayPreload = readRepo('electron/overlayPreload.cjs')
  assert.match(
    overlayPreload,
    /toggleStoryOverlayCurrentStepOnly:\s*\(enabled\)\s*=>\s*ipcRenderer\.send\('story-overlay-toggle-current-step-only',\s*Boolean\(enabled\)\)/
  )
})

test('2. storyStepTokens 正确解析 **强调**（不显示星号）及地点/Boss/天赋点任务且无损', () => {
  const crabSample = '**杀蟹boss(天赋点任务)**'
  const crabTokens = tokenizeStoryStep(crabSample)
  assert.equal(crabTokens.map(t => t.text).join(''), crabSample)
  assert.equal(crabTokens.some(t => t.label.includes('*')), false, '渲染文本不应残留星号')
  assert.equal(crabTokens.some(t => t.type === STORY_STEP_TOKEN_TYPES.boss && t.label === '蟹boss' && t.emphasis === true), true)
  assert.equal(crabTokens.some(t => t.type === STORY_STEP_TOKEN_TYPES.passive && t.label === '天赋点任务' && t.emphasis === true), true)

  const hillockSample = '**去杀 西拉克 进城**'
  const hillockTokens = tokenizeStoryStep(hillockSample)
  assert.equal(hillockTokens.map(t => t.text).join(''), hillockSample)
  assert.equal(hillockTokens.some(t => t.label.includes('*')), false)
  assert.equal(hillockTokens.some(t => t.type === STORY_STEP_TOKEN_TYPES.boss && t.label === '西拉克' && t.emphasis === true), true)
  assert.equal(hillockTokens.some(t => t.type === STORY_STEP_TOKEN_TYPES.emphasis && t.label.includes('去杀')), true)

  const act1Step = '绝望岩滩：一路向右跑，途中拿技能石并击杀西拉克进狮眼守望，领初始技能与宝石。'
  const act1Tokens = tokenizeStoryStep(act1Step)
  assert.equal(act1Tokens.map(t => t.text).join(''), act1Step)
  assert.deepEqual(
    act1Tokens.filter(t => t.type === STORY_STEP_TOKEN_TYPES.location).map(t => t.label),
    ['绝望岩滩', '狮眼守望']
  )
  assert.deepEqual(
    act1Tokens.filter(t => t.type === STORY_STEP_TOKEN_TYPES.boss).map(t => t.label),
    ['西拉克']
  )

  // 任务书名号内不误判 Boss
  const questTitleSample = '遗物圣所：找齐 3 件《奇塔弗的受难》[+1天赋 +2后悔]'
  const questTokens = tokenizeStoryStep(questTitleSample)
  assert.equal(questTokens.map(t => t.text).join(''), questTitleSample)
  assert.equal(questTokens.some(t => t.type === STORY_STEP_TOKEN_TYPES.boss), false)
  assert.equal(questTokens.some(t => t.type === STORY_STEP_TOKEN_TYPES.location && t.label === '遗物圣所'), true)
  assert.equal(questTokens.some(t => t.type === STORY_STEP_TOKEN_TYPES.passive && t.label === '+1天赋 +2后悔'), true)

  // 边界情况：未闭合星号、空星号、复合区域名优先于短 Boss 名
  const edgeSample = '德瑞的污水坑：击杀德瑞，保留未闭合 **文本 与空 **** 星号'
  const edgeTokens = tokenizeStoryStep(edgeSample)
  assert.equal(edgeTokens.map(t => t.text).join(''), edgeSample)
  assert.equal(edgeTokens.some(t => t.type === STORY_STEP_TOKEN_TYPES.location && t.label === '德瑞的污水坑'), true)
  assert.equal(edgeTokens.some(t => t.type === STORY_STEP_TOKEN_TYPES.boss && t.label === '德瑞'), true)
})

test('3. 技能已购买状态按预设同名归一化持久化、跨章节延续、兼容旧 key 并防止主辅误撞', () => {
  // 归一化口径：剥离等级/章节后缀，保留主动/辅助/强辅区分
  assert.equal(normalizePurchasedSkillKey('附加闪电伤害 (辅) (8)'), '附加闪电伤害(辅)')
  assert.equal(normalizePurchasedSkillKey('附加闪电伤害（辅）'), '附加闪电伤害(辅)')
  assert.equal(normalizePurchasedSkillKey('精准破坏 (辅助) (18)'), '精准破坏(辅)')
  assert.equal(normalizePurchasedSkillKey('精准破坏（辅）(Act 2)'), '精准破坏(辅)')
  assert.equal(normalizePurchasedSkillKey('电弧(12)'), '电弧')
  assert.equal(normalizePurchasedSkillKey('电弧 (第2章)'), '电弧')
  assert.equal(normalizePurchasedSkillKey('电弧 Lv.12'), '电弧')
  assert.equal(normalizePurchasedSkillKey('Added Lightning Damage Support (8)'), 'added lightning damage support')
  assert.equal(normalizePurchasedSkillKey('Added Lightning Damage Support'), 'added lightning damage support')

  // 主/辅与强辅绝不误撞
  assert.notEqual(normalizePurchasedSkillKey('穿透'), normalizePurchasedSkillKey('穿透（辅）'))
  assert.notEqual(normalizePurchasedSkillKey('附加闪电伤害（辅）'), normalizePurchasedSkillKey('附加闪电伤害（强辅）'))
  assert.notEqual(normalizePurchasedSkillKey('Spark'), normalizePurchasedSkillKey('Spark Support'))

  const storage = createMemoryStorage()
  const base = createDefaultStoryData()
  const casterPreset = base.skillPresets[0]
  const bowPreset = base.skillPresets[1]
  // Act 1 副输出第 3 个是 秘术增强（辅），Act 2 副输出也有 秘术增强（辅）（不同 skill.id）
  const act1ArcaneSurge = casterPreset.chapterSkills[0].skillGroups[1].skills.find(s => s.gemSlug === 'Arcane_Surge_Support')
  const act2ArcaneSurge = casterPreset.chapterSkills[1].skillGroups[1].skills.find(s => s.gemSlug === 'Arcane_Surge_Support')
  const act4Arc = casterPreset.chapterSkills[3].skillGroups[0].skills[0]
  const bowAct1Skill = bowPreset.chapterSkills[0].skillGroups[0].skills[0]
  assert.ok(act1ArcaneSurge && act2ArcaneSurge && act1ArcaneSurge.id !== act2ArcaneSurge.id)

  // 兼容历史旧格式 { [chapterIndex]: [skillId, ...] }：平滑迁移为按预设归一化技能名数组，裁剪无效 ID
  const saved = writeStoryData({
    ...base,
    purchasedSkillsByPresetId: {
      [casterPreset.id]: {
        0: [act1ArcaneSurge.id, act1ArcaneSurge.id, 'non-existent-skill'],
        3: [act4Arc.id]
      },
      [bowPreset.id]: {
        0: [bowAct1Skill.id]
      }
    }
  }, storage)
  assert.equal(saved, true)

  const expectedCasterKeys = [
    normalizePurchasedSkillKey(act1ArcaneSurge),
    normalizePurchasedSkillKey(act4Arc)
  ]
  const expectedBowKeys = [normalizePurchasedSkillKey(bowAct1Skill)]

  const contextRaw = JSON.parse(storage.getItem(STORY_CONTEXT_STORAGE_KEY))
  assert.deepEqual(contextRaw.purchasedSkillsByPresetId, {
    [casterPreset.id]: expectedCasterKeys,
    [bowPreset.id]: expectedBowKeys
  })

  const reloaded = readStoryData(storage)
  assert.deepEqual(reloaded.purchasedSkillsByPresetId, {
    [casterPreset.id]: expectedCasterKeys,
    [bowPreset.id]: expectedBowKeys
  })

  // 跨章节同名延续：Act 1 勾选的 秘术增强（辅），切到 Act 2 自动为 purchased: true（即使 skill.id 不同）
  const act2Snap = buildStorySnapshot(
    reloaded.storyPresets[0].chapters,
    reloaded.storyPresets[0].chapters[1].steps[0].id,
    casterPreset.chapterSkills[1].skillGroups,
    {
      purchasedSkillKeys: reloaded.purchasedSkillsByPresetId[casterPreset.id],
      chapterIndex: 1,
      skillPresetId: casterPreset.id
    }
  )
  assert.equal(act2Snap.chapter.chapterIndex, 1)
  assert.equal(act2Snap.chapter.skillPresetId, casterPreset.id)
  const act2SnapArcane = act2Snap.chapter.skillGroups[1].skills.find(s => s.id === act2ArcaneSurge.id)
  const act2SnapOrb = act2Snap.chapter.skillGroups[1].skills.find(s => s.id !== act2ArcaneSurge.id)
  assert.equal(act2SnapArcane?.purchased, true)
  assert.equal('purchased' in act2SnapOrb, false)

  // 带等级后缀自由文本与主/辅不误撞的快照校验
  const customChapters = [
    { id: 'c1', name: '第一章', steps: [{ id: 'st1', text: '一步' }] }
  ]
  const customGroups = [{
    id: 'cg1',
    name: '自定义',
    skills: [
      { id: 'k1', name: '附加闪电伤害（辅）', color: 'blue' },
      { id: 'k2', name: '穿透', color: 'green' },
      { id: 'k3', name: '穿透 (辅) (4)', color: 'green' },
      { id: 'k4', name: 'Spark', color: 'blue' },
      { id: 'k5', name: 'Spark Support (1)', color: 'blue' }
    ]
  }]
  const customSnap = buildStorySnapshot(customChapters, 'st1', customGroups, {
    purchasedSkillKeys: ['附加闪电伤害 (辅) (8)', '穿透（辅）', 'Spark']
  })
  const byId = Object.fromEntries(customSnap.chapter.skillGroups[0].skills.map(s => [s.id, s]))
  assert.equal(byId.k1.purchased, true, '带等级后缀的辅助技能应匹配同类无后缀辅助技能')
  assert.equal('purchased' in byId.k2, false, '已购 穿透（辅） 不应误撞主动技能 穿透')
  assert.equal(byId.k3.purchased, true, '穿透 (辅) (4) 应匹配 穿透（辅）')
  assert.equal(byId.k4.purchased, true, 'Spark 应命中')
  assert.equal('purchased' in byId.k5, false, '已购 Spark 不应误撞 Spark Support')

  // normalizePurchasedSkillsByPresetId 丢弃已删除方案、非法章节键和无效项
  const normalized = normalizePurchasedSkillsByPresetId({
    'removed-preset': { 0: [act1ArcaneSurge.id] },
    [casterPreset.id]: { '-1': [act1ArcaneSurge.id], 99: [act1ArcaneSurge.id], 0: [act1ArcaneSurge.id] }
  }, base.skillPresets)
  assert.deepEqual(normalized, { [casterPreset.id]: [normalizePurchasedSkillKey(act1ArcaneSurge)] })
})

test('4. Pinia Store 集成：只显示当前步骤、跨章节同名延续与取消同步、预设隔离与一键清空', async (t) => {
  withStorage(t)
  const server = await withViteServer(t)
  const [
    { electronApi },
    { useSettingsStore },
    { useStoryStore }
  ] = await Promise.all([
    server.ssrLoadModule('/src/api/electron.js'),
    server.ssrLoadModule('/src/domains/settings/settingsStore.js'),
    server.ssrLoadModule('/src/stores/story.js')
  ])

  let overlaySkillListener = null
  const syncedSnapshots = []
  const origStoryApi = { ...electronApi.storyOverlay }
  electronApi.storyOverlay.onSkillPurchasedToggled = cb => {
    overlaySkillListener = cb
    return () => { if (overlaySkillListener === cb) overlaySkillListener = null }
  }
  electronApi.storyOverlay.update = async snap => {
    syncedSnapshots.push(snap)
    return { success: true }
  }
  t.after(() => Object.assign(electronApi.storyOverlay, origStoryApi))

  setActivePinia(createPinia())
  const settings = useSettingsStore()
  const story = useStoryStore()
  story.overlayVisible = true

  // 只显示当前步骤默认关闭，开启后实时反映到 snapshot
  assert.equal(settings.storyOverlayCurrentStepOnly, false)
  assert.equal(story.snapshot.modules.currentStepOnly, false)
  settings.updateStoryOverlayCurrentStepOnly(true)
  assert.equal(story.snapshot.modules.currentStepOnly, true)

  // 通过浮窗回传 IPC 事件在第一章勾选「重盾冲锋」，切到第二章自动延续已购状态
  const disposeOverlay = story.listenOverlayEvents()
  const act1Chapter = story.chapters[0]
  const act2Chapter = story.chapters[1]
  const act1ShieldCharge = story.currentSkillGroups
    .flatMap(g => g.skills)
    .find(s => s.gemSlug === 'Shield_Charge')
  const act2ShieldCharge = story.currentSkillPreset.chapterSkills[1].skillGroups
    .flatMap(g => g.skills)
    .find(s => s.gemSlug === 'Shield_Charge')
  assert.ok(act1ShieldCharge && act2ShieldCharge && act1ShieldCharge.id !== act2ShieldCharge.id)
  assert.equal(story.currentSkillPresetPurchasedCount, 0)

  overlaySkillListener({
    skillId: act1ShieldCharge.id,
    skillName: act1ShieldCharge.name,
    chapterIndex: 0,
    skillPresetId: story.currentSkillPresetId
  })
  assert.equal(story.currentSkillPresetPurchasedCount, 1)
  assert.equal(
    story.snapshot.chapter.skillGroups.flatMap(g => g.skills).find(s => s.id === act1ShieldCharge.id)?.purchased,
    true
  )

  // 切换到第二章：同名「重盾冲锋」自动延续已购状态
  story.selectStep(act2Chapter.id, act2Chapter.steps[0].id)
  assert.equal(story.currentChapterIndex, 1)
  assert.equal(
    story.snapshot.chapter.skillGroups.flatMap(g => g.skills).find(s => s.id === act2ShieldCharge.id)?.purchased,
    true,
    '切到第二章后同名技能应自动延续已购状态'
  )

  // 在第二章通过浮窗取消勾选：第二章与第一章同步取消，且触发浮窗快照同步
  const prevSyncCount = syncedSnapshots.length
  overlaySkillListener({
    skillId: act2ShieldCharge.id,
    skillName: act2ShieldCharge.name,
    chapterIndex: 1,
    skillPresetId: story.currentSkillPresetId
  })
  assert.equal(story.currentSkillPresetPurchasedCount, 0)
  assert.equal(
    'purchased' in story.snapshot.chapter.skillGroups.flatMap(g => g.skills).find(s => s.id === act2ShieldCharge.id),
    false
  )
  assert.ok(syncedSnapshots.length > prevSyncCount, '取消勾选后应即时同步浮窗')
  story.selectStep(act1Chapter.id, act1Chapter.steps[0].id)
  assert.equal(
    'purchased' in story.snapshot.chapter.skillGroups.flatMap(g => g.skills).find(s => s.id === act1ShieldCharge.id),
    false,
    '切回第一章后同名技能也应同步为未购'
  )

  // 跨技能方案隔离 + 切换预设不串态 + 一键清空仅清空当前方案
  story.toggleSkillPurchased({ skillId: act1ShieldCharge.id })
  const secondPreset = story.skillPresets[1]
  const secondSkill = secondPreset.chapterSkills[0].skillGroups[0].skills[0]
  story.toggleSkillPurchased({ skillId: secondSkill.id, chapterIndex: 0, skillPresetId: secondPreset.id })
  assert.equal(story.currentSkillPresetPurchasedCount, 1)

  // 切换到第二个预设时仅看到第二个预设的已购，不串第一个预设
  story.switchSkillPreset(secondPreset.id)
  assert.equal(story.currentSkillPresetPurchasedCount, 1)
  assert.equal(
    story.snapshot.chapter.skillGroups.flatMap(g => g.skills).some(s => s.name === act1ShieldCharge.name && s.purchased),
    false
  )
  assert.equal(
    story.snapshot.chapter.skillGroups.flatMap(g => g.skills).find(s => s.id === secondSkill.id)?.purchased,
    true
  )

  // 切回第一个预设清空已购，第二个预设不受影响
  story.switchSkillPreset(story.skillPresets[0].id)
  assert.equal(story.clearCurrentSkillPresetPurchased(), true)
  assert.equal(story.currentSkillPresetPurchasedCount, 0)
  assert.deepEqual(story.purchasedSkillsByPresetId[secondPreset.id], [normalizePurchasedSkillKey(secondSkill)])
  disposeOverlay()
  assert.equal(overlaySkillListener, null)

  // 验证编辑页包含安静的「清空已购」入口
  const storyView = readRepo('src/domains/story/StoryView.vue')
  assert.match(storyView, /class="clear-purchased-button"/)
  assert.match(storyView, />清空已购</)
})

test('5. 浮窗 SSR 渲染：只显示当前步骤、特殊文字高亮、已购收起、满组折叠与临时展开', async (t) => {
  const server = await withViteServer(t)
  const { default: StoryOverlayView } = await server.ssrLoadModule('/src/domains/story/StoryOverlayView.vue')

  const baseSnapshot = {
    previous: { chapterId: 'c1', chapterName: '第一章', stepId: 's1', text: '**去杀 西拉克 进城**' },
    current: { chapterId: 'c1', chapterName: '第一章', stepId: 's2', text: '水声之渊：**杀蟹boss(天赋点任务)**，然后 [回城/重登]' },
    next: { chapterId: 'c1', chapterName: '第一章', stepId: 's3', text: '沉寂海崖：沿路 [开传送点]（地形：看石块指路）' },
    chapter: {
      id: 'c1',
      name: '第四章 · 统治者之殿',
      chapterIndex: 3,
      skillPresetId: 'default',
      skillGroups: [
        {
          id: 'g1',
          name: '主技能',
          skills: [
            { id: 's1', name: '电弧', color: 'blue', requiredLevel: 12, purchased: true },
            { id: 's2', name: '闪电穿透（辅）', color: 'blue', requiredLevel: 31 }
          ]
        },
        {
          id: 'g2',
          name: '位移',
          skills: [
            { id: 's3', name: '烈焰冲刺', color: 'blue', requiredLevel: 10, purchased: true },
            { id: 's4', name: '重盾冲锋', color: 'red', requiredLevel: 4, purchased: true }
          ]
        }
      ]
    },
    modules: { story: true, skills: true, currentStepOnly: false },
    timer: { enabled: false, status: 'idle', pauseReason: '', elapsedMs: 0, currentAct: 0, currentActElapsedMs: 0, splitsCount: 0 }
  }

  // 默认模式：显示上/当前/下 3 步；特殊文本高亮且零星号；部分已购收起、全部已购折叠为紧凑 pill
  const htmlNormal = load(await renderToString(createSSRApp(StoryOverlayView, { previewState: baseSnapshot })))
  assert.equal(htmlNormal('.steps .step').length, 3)
  assert.equal(htmlNormal('.steps .step.neighbor').length, 2)
  assert.equal(htmlNormal('.steps').text().includes('**'), false, '步骤区不应渲染双星号')
  assert.equal(htmlNormal('.step.current .step-token-location').text().trim(), '水声之渊')
  assert.equal(htmlNormal('.step.current .step-token-boss').text().trim(), '蟹boss')
  assert.equal(htmlNormal('.step.current .step-token-passive').text().trim(), '天赋点任务')
  assert.equal(htmlNormal('.step.current .step-token-action').text().trim(), '回城/重登')
  assert.equal(htmlNormal('.step.neighbor').first().find('.step-token-boss').text().trim(), '西拉克')

  // g1 部分已购：只渲染 1 个未购技能 + 1 个已购数量入口，不渲染已购技能占用行内空间
  assert.equal(htmlNormal('.skill-group').length, 1)
  assert.equal(htmlNormal('.skill-group .skill-tag').length, 1)
  assert.match(htmlNormal('.skill-group .skill-tag').text(), /闪电穿透/)
  assert.equal(htmlNormal('.skill-group .purchased-peek-btn').text().trim(), '1')

  // g2 全部买齐：折叠为紧凑 .completed-group-pill（含组名与勾选图标）
  assert.equal(htmlNormal('.completed-skill-groups .completed-group-pill').length, 1)
  assert.equal(htmlNormal('.completed-group-pill .completed-group-name').text().trim(), '位移')
  assert.equal(htmlNormal('.completed-group-pill .group-check-icon').length, 1)

  // 临时展开 g1 & g2：显示全部已购技能且每个已购技能前有勾选图标
  const htmlExpanded = load(await renderToString(createSSRApp(StoryOverlayView, {
    previewState: baseSnapshot,
    previewExpandedGroupIds: ['g1', 'g2']
  })))
  assert.equal(htmlExpanded('.skill-group').length, 2)
  assert.equal(htmlExpanded('.completed-group-pill').length, 0)
  assert.equal(htmlExpanded('.skill-tag.purchased').length, 3)
  assert.equal(htmlExpanded('.skill-tag.purchased .skill-check-icon').length, 3)

  // 只显示当前步骤模式：隐藏上一步和下一步
  const htmlCurrentOnly = load(await renderToString(createSSRApp(StoryOverlayView, {
    previewState: {
      ...baseSnapshot,
      modules: { story: true, skills: true, currentStepOnly: true }
    }
  })))
  assert.equal(htmlCurrentOnly('.steps .step').length, 1)
  assert.equal(htmlCurrentOnly('.steps .step.current').length, 1)
  assert.equal(htmlCurrentOnly('.steps .step.neighbor').length, 0)

  // 深浅色主题变量契约检查 + 已购技能保留红/绿/蓝/白宝石原色（不硬覆写为统一绿色）
  const overlaySrc = readRepo('src/domains/story/StoryOverlayView.vue')
  assert.match(overlaySrc, /:global\(html\.app-light-theme \.story-overlay\)/)
  assert.match(overlaySrc, /--story-token-location:/)
  assert.match(overlaySrc, /--story-token-boss:/)
  assert.match(overlaySrc, /--story-token-passive-text:/)
  const purchasedRuleMatch = overlaySrc.match(/\.skill-tag\.purchased\s*\{([^}]*)\}/)
  assert.ok(purchasedRuleMatch, '应存在 .skill-tag.purchased 样式规则')
  const purchasedRuleBody = purchasedRuleMatch[1]
  assert.match(purchasedRuleBody, /opacity:\s*0\.(?:5[5-9]|6[0-2])/)
  assert.match(purchasedRuleBody, /text-decoration:\s*line-through/)
  assert.doesNotMatch(purchasedRuleBody, /--story-done-|background:|border-color:|color:/, '已购技能不得硬覆盖为统一绿色，应保留原宝石色')
  assert.doesNotMatch(overlaySrc, /\.skill-tag\.purchased\s+\.skill-check-icon\s*\{[^}]*--story-done-/, '已购勾选图标应继承原宝石色')
})

test('6. 剧情浮窗动态热区穿透与几何上报：技能标签悬停可点、移开穿透、零 forward:true', () => {
  const normalized = normalizeStoryInteractiveRects([
    { x: 10.4, y: 20.6, width: 80.2, height: 22.1 },
    { x: 0, y: 0, width: 0, height: 10 },
    null
  ])
  assert.deepEqual(normalized, [{ x: 10, y: 21, width: 80, height: 22 }])
  assert.equal(storyInteractiveRectsEqual(normalized, [{ x: 10, y: 21, width: 80, height: 22 }]), true)
  assert.equal(storyInteractiveRectsEqual(normalized, []), false)

  const overlayBounds = { x: 100, y: 50, width: 460, height: 220 }
  assert.equal(isPointInStoryInteractiveRects({ x: 120, y: 75 }, overlayBounds, normalized), true)
  assert.equal(isPointInStoryInteractiveRects({ x: 109, y: 75 }, overlayBounds, normalized), false)

  // 几何上报去重 interactiveRects
  const syncedRects = []
  const report = createStoryOverlayGeometryReporter({
    resize: () => {},
    updateLayout: () => {},
    syncInteractiveRects: rects => syncedRects.push(rects)
  })
  report({ height: 200, interactiveRects: [{ x: 10, y: 20, width: 80, height: 22 }] })
  report({ height: 200, interactiveRects: [{ x: 10.2, y: 19.8, width: 80.1, height: 22.2 }] })
  assert.equal(syncedRects.length, 1)
  report({ height: 200, interactiveRects: [] })
  assert.equal(syncedRects.length, 2)

  // 主进程控制器：鼠标移入技能标签取消穿透，移出恢复穿透，且始终 forward: false
  let cursor = { x: 0, y: 0 }
  const ignoreCalls = []
  let createdWin = null
  class FakeBrowserWindow extends EventEmitter {
    constructor(opts) {
      super()
      this.bounds = { x: opts.x ?? 100, y: opts.y ?? 50, width: opts.width ?? 460, height: opts.height ?? 220 }
      this.visible = false
      this.destroyed = false
      this.webContents = new EventEmitter()
      this.webContents.isLoadingMainFrame = () => false
      this.webContents.send = () => {}
      createdWin = this
    }
    setAlwaysOnTop() {}
    setIgnoreMouseEvents(ignore, opts) { ignoreCalls.push([ignore, opts]) }
    setOpacity() {}
    setTitle() {}
    loadURL() {}
    loadFile() {}
    isDestroyed() { return this.destroyed }
    isVisible() { return this.visible }
    getBounds() { return { ...this.bounds } }
    setBounds(b) { this.bounds = { ...this.bounds, ...b } }
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    destroy() { this.destroyed = true; this.emit('closed') }
  }

  const ctrl = createStoryOverlayController({
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getAllDisplays: () => [{ id: 1, workArea: { x: 0, y: 0, width: 3840, height: 2160 } }],
      getPrimaryDisplay: () => ({ id: 1, workArea: { x: 0, y: 0, width: 3840, height: 2160 } }),
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 3840, height: 2160 } }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 3840, height: 2160 } }),
      getCursorScreenPoint: () => cursor
    },
    loadWindowState: () => ({ storyOverlayBounds: { x: 100, y: 50 } }),
    saveWindowState: () => {},
    installExternalLinkPolicy: () => {}
  })

  ctrl.createStoryOverlayWindow(null, { opacity: 100 })
  createdWin.webContents.emit('did-finish-load')
  ignoreCalls.length = 0

  // 鼠标移到技能标签热区
  cursor = { x: 100 + 300, y: 50 + 80 }
  ctrl.updateStoryOverlayInteractiveRects([{ x: 280, y: 70, width: 64, height: 22 }])
  assert.deepEqual(ignoreCalls.at(-1), [false, { forward: false }])

  // 鼠标移出热区（清空或离开）
  cursor = { x: 100 + 40, y: 50 + 80 }
  ctrl.updateStoryOverlayInteractiveRects([{ x: 280, y: 70, width: 64, height: 20 }])
  assert.deepEqual(ignoreCalls.at(-1), [true, { forward: false }])

  ctrl.closeStoryOverlayWindow()
  assert.equal(ignoreCalls.every(([, opts]) => opts?.forward === false), true)
})
