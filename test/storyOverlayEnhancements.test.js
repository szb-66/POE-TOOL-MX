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

test('3. 技能已购买状态按技能方案与章节持久化、裁剪无效 ID 并支持清空', () => {
  const storage = createMemoryStorage()
  const base = createDefaultStoryData()
  const casterPreset = base.skillPresets[0]
  const bowPreset = base.skillPresets[1]
  const act1SkillId = casterPreset.chapterSkills[0].skillGroups[0].skills[0].id
  const act4SkillId = casterPreset.chapterSkills[3].skillGroups[0].skills[0].id
  const bowAct1SkillId = bowPreset.chapterSkills[0].skillGroups[0].skills[0].id

  const saved = writeStoryData({
    ...base,
    purchasedSkillsByPresetId: {
      [casterPreset.id]: {
        0: [act1SkillId, act1SkillId, 'non-existent-skill'],
        3: [act4SkillId]
      },
      [bowPreset.id]: {
        0: [bowAct1SkillId]
      }
    }
  }, storage)
  assert.equal(saved, true)

  const contextRaw = JSON.parse(storage.getItem(STORY_CONTEXT_STORAGE_KEY))
  assert.deepEqual(contextRaw.purchasedSkillsByPresetId, {
    [casterPreset.id]: { 0: [act1SkillId], 3: [act4SkillId] },
    [bowPreset.id]: { 0: [bowAct1SkillId] }
  })

  const reloaded = readStoryData(storage)
  assert.deepEqual(reloaded.purchasedSkillsByPresetId, {
    [casterPreset.id]: { 0: [act1SkillId], 3: [act4SkillId] },
    [bowPreset.id]: { 0: [bowAct1SkillId] }
  })

  const snap = buildStorySnapshot(
    reloaded.storyPresets[0].chapters,
    reloaded.storyPresets[0].chapters[0].steps[0].id,
    casterPreset.chapterSkills[0].skillGroups,
    {
      purchasedSkillIds: reloaded.purchasedSkillsByPresetId[casterPreset.id]['0'],
      chapterIndex: 0,
      skillPresetId: casterPreset.id
    }
  )
  assert.equal(snap.chapter.chapterIndex, 0)
  assert.equal(snap.chapter.skillPresetId, casterPreset.id)
  assert.equal(snap.chapter.skillGroups[0].skills[0].purchased, true)
  assert.equal('purchased' in snap.chapter.skillGroups[0].skills[1], false)

  // normalizePurchasedSkillsByPresetId 丢弃已删除方案和无效章节键
  const normalized = normalizePurchasedSkillsByPresetId({
    'removed-preset': { 0: [act1SkillId] },
    [casterPreset.id]: { '-1': [act1SkillId], 99: [act1SkillId], 0: [act1SkillId] }
  }, base.skillPresets)
  assert.deepEqual(normalized, { [casterPreset.id]: { 0: [act1SkillId] } })
})

test('4. Pinia Store 集成：只显示当前步骤、浮窗点击事件持久化与编辑页一键清空', async (t) => {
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
  const origStoryApi = { ...electronApi.storyOverlay }
  electronApi.storyOverlay.onSkillPurchasedToggled = cb => {
    overlaySkillListener = cb
    return () => { if (overlaySkillListener === cb) overlaySkillListener = null }
  }
  electronApi.storyOverlay.update = async () => ({ success: true })
  t.after(() => Object.assign(electronApi.storyOverlay, origStoryApi))

  setActivePinia(createPinia())
  const settings = useSettingsStore()
  const story = useStoryStore()

  // 只显示当前步骤默认关闭，开启后实时反映到 snapshot
  assert.equal(settings.storyOverlayCurrentStepOnly, false)
  assert.equal(story.snapshot.modules.currentStepOnly, false)
  settings.updateStoryOverlayCurrentStepOnly(true)
  assert.equal(story.snapshot.modules.currentStepOnly, true)

  // 通过浮窗回传 IPC 事件勾选技能并持久化
  const disposeOverlay = story.listenOverlayEvents()
  const firstSkill = story.currentSkillGroups[0].skills[0]
  assert.equal(story.currentSkillPresetPurchasedCount, 0)
  overlaySkillListener({
    skillId: firstSkill.id,
    chapterIndex: story.currentChapterIndex,
    skillPresetId: story.currentSkillPresetId
  })
  assert.equal(story.currentSkillPresetPurchasedCount, 1)
  assert.equal(story.snapshot.chapter.skillGroups[0].skills[0].purchased, true)

  // 再次点击取消勾选
  overlaySkillListener({
    skillId: firstSkill.id,
    chapterIndex: story.currentChapterIndex,
    skillPresetId: story.currentSkillPresetId
  })
  assert.equal(story.currentSkillPresetPurchasedCount, 0)
  assert.equal('purchased' in story.snapshot.chapter.skillGroups[0].skills[0], false)

  // 跨技能方案隔离 + 一键清空仅清空当前方案
  story.toggleSkillPurchased({ skillId: firstSkill.id })
  const secondPreset = story.skillPresets[1]
  const secondSkill = secondPreset.chapterSkills[0].skillGroups[0].skills[0]
  story.toggleSkillPurchased({ skillId: secondSkill.id, chapterIndex: 0, skillPresetId: secondPreset.id })
  assert.equal(story.currentSkillPresetPurchasedCount, 1)

  assert.equal(story.clearCurrentSkillPresetPurchased(), true)
  assert.equal(story.currentSkillPresetPurchasedCount, 0)
  assert.deepEqual(story.purchasedSkillsByPresetId[secondPreset.id], { 0: [secondSkill.id] })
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

  // 深浅色主题变量契约检查
  const overlaySrc = readRepo('src/domains/story/StoryOverlayView.vue')
  assert.match(overlaySrc, /:global\(html\.app-light-theme \.story-overlay\)/)
  assert.match(overlaySrc, /--story-token-location:/)
  assert.match(overlaySrc, /--story-token-boss:/)
  assert.match(overlaySrc, /--story-token-passive-text:/)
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
