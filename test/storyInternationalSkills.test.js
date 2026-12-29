import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createPinia, setActivePinia } from 'pinia'
import { createServer as createViteServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { load } from 'cheerio'
import { serverContext } from '../shared/serverMode.js'
import {
  applySkillCatalogSelection,
  ensureSkillCatalogsLoaded,
  loadSkillCatalog,
  resolveSkillForServer,
  searchSkillCatalog
} from '../src/domains/story/skillCatalog.js'
import { buildStorySnapshot } from '../src/utils/storyGuide.js'
import { createDefaultVendorConfig } from '../src/domains/regex/vendorConfig.js'
import { generateVendorRegex } from '../src/domains/regex/vendorRegex.js'

const readRepo = relPath => readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8')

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

function withInternationalEnv(t) {
  const storage = createMemoryStorage()
  const prevStorage = globalThis.localStorage
  const prevWindow = globalThis.window
  globalThis.localStorage = storage
  globalThis.window = {
    electronAPI: {
      serverContext: serverContext('international')
    }
  }
  t.after(() => {
    if (prevStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prevStorage
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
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

test('国际服离线双语加载与简/繁/英联合检索覆盖 3.30 全量 838 条技能', async () => {
  const intlCatalog = await loadSkillCatalog('international')
  assert.equal(intlCatalog.patch, '3.30.0')
  assert.equal(intlCatalog.skills.length, 838)

  // 无任何客户端 aliases（模拟纯英文客户端/未扫描目录/离线）：
  // 1) 简/繁/英均可搜出 3.30 技能，联想项显示中英对照
  for (const query of ['电弧', '電弧', 'Arc', 'ARC']) {
    const results = searchSkillCatalog(intlCatalog.skills, query, 20)
    const arc = results.find(item => item.name === 'Arc')
    assert.ok(arc, `查询「${query}」应命中电弧`)
    assert.equal(arc.displayName, '电弧')
    assert.equal(arc.cnName, '电弧')
    assert.equal(arc.enName, 'Arc')
    assert.equal(arc.value, '电弧 / Arc(12)')
  }

  // 2) 繁体与 3.30 新增宝石离线可搜且展示中文
  const traditionalHits = searchSkillCatalog(intlCatalog.skills, '閃電箭矢', 20)
  assert.ok(traditionalHits.some(item => item.name === 'Lightning Arrow' && item.value === '闪电箭矢 / Lightning Arrow(12)'))

  const holyStrikeHits = searchSkillCatalog(intlCatalog.skills, 'Holy Strike', 20)
  assert.ok(holyStrikeHits.length > 0)
  assert.match(holyStrikeHits[0].displayName, /[\u3400-\u9fff]/, '3.30 新增技能必须有中文展示名')
  assert.match(holyStrikeHits[0].value, / \/ Holy Strike\(\d+\)$/)

  // 3) 国际服选定技能写回稳定元数据，resolveSkillForServer 优先中文且保留 enName
  const draftSkill = { id: 'custom-1', name: '', color: 'red' }
  applySkillCatalogSelection(draftSkill, holyStrikeHits[0])
  assert.ok(draftSkill.gemId && draftSkill.gemSlug)
  const resolvedNoAlias = resolveSkillForServer(draftSkill, 'international')
  assert.equal(resolvedNoAlias.displayName, holyStrikeHits[0].cnName)
  assert.equal(resolvedNoAlias.enName, 'Holy Strike')

  // 4) 客户端词典对纯英文短路或单条多义过滤返回原样英文时，绝不覆盖内置中文；有有效中文译名时优先客户端译名
  const mixedAliases = new Map([
    ['Arc', { text: 'Arc', aliases: ['電弧'], displayText: '電弧' }],
    ['Rolling Magma', { text: 'Rolling Magma', aliases: ['Rolling Magma'], displayText: 'Rolling Magma' }]
  ])
  const arcSkill = { id: 's-arc', name: 'Arc', gemId: 'gem:fd0ce5f0949ae6d1', gemSlug: 'Arc', color: 'blue', requiredLevel: 12, kind: 'active' }
  const magmaSkill = { id: 's-magma', name: 'Rolling Magma', gemId: 'gem:5838909a18b76082', gemSlug: 'Rolling_Magma', color: 'blue', requiredLevel: 1, kind: 'active' }

  const resolvedArc = resolveSkillForServer(arcSkill, 'international', mixedAliases)
  assert.equal(resolvedArc.displayName, '電弧')
  assert.equal(resolvedArc.cnName, '电弧')
  assert.equal(resolvedArc.enName, 'Arc')

  const resolvedMagma = resolveSkillForServer(magmaSkill, 'international', mixedAliases)
  assert.equal(resolvedMagma.displayName, '熔岩奔涌', '词典返回原样英文时应兜底内置 3.30 简体中文')
  assert.equal(resolvedMagma.enName, 'Rolling Magma')
})

test('国际服 Store 共享词库与汉化别名：纯英文端零 IPC 且浮窗全中文，汉化端优先客户端译名并去重请求', async (t) => {
  withInternationalEnv(t)
  const server = await withViteServer(t)
  const [
    { electronApi },
    { setGameLanguageContext, disposeGameLanguageSubscription },
    { useStoryStore }
  ] = await Promise.all([
    server.ssrLoadModule('/src/api/electron.js'),
    server.ssrLoadModule('/src/utils/gameLanguageState.js'),
    server.ssrLoadModule('/src/stores/story.js')
  ])

  const catalogCalls = []
  let localizationStateListener = null
  const origLocalization = { ...electronApi.localization }
  electronApi.localization.status = async () => ({ success: true, data: { mode: null, mappingState: 'none' } })
  electronApi.localization.onState = cb => {
    localizationStateListener = cb
    return () => { if (localizationStateListener === cb) localizationStateListener = null }
  }
  electronApi.localization.catalog = async ({ texts }) => {
    catalogCalls.push(texts.length)
    return {
      success: true,
      data: {
        revision: 'rev-tw-1',
        aliases: texts.map(text => {
          if (text === 'Rolling Magma') return { text, aliases: ['熔岩翻騰'], displayText: '熔岩翻騰' }
          if (text === 'Flame Wall') return { text, aliases: ['Flame Wall'], displayText: 'Flame Wall' }
          return { text, aliases: [text], displayText: text }
        })
      }
    }
  }
  t.after(() => {
    disposeGameLanguageSubscription()
    Object.assign(electronApi.localization, origLocalization)
  })

  // 场景 A：国际服纯英文 / 未扫描目录 -> 不调用 localization:catalog，浮窗与快照均显示内置 3.30 简体中文并附带 enName
  setGameLanguageContext({ serverId: 'international', localizationStatus: { mode: null, mappingState: 'none' } })
  setActivePinia(createPinia())
  const story = useStoryStore()
  await story.ensureSkillDirectoryReady()

  assert.equal(catalogCalls.length, 0, '纯英文国际服不应发起 localization:catalog 请求')
  assert.equal(story.skillCatalogSkills.length, 838)
  const act1SkillsEnClient = story.snapshot.chapter.skillGroups.flatMap(g => g.skills)
  const magmaSnap = act1SkillsEnClient.find(s => s.gemSlug === 'Rolling_Magma')
  const flameWallSnap = act1SkillsEnClient.find(s => s.gemSlug === 'Flame_Wall')
  assert.equal(magmaSnap?.name, '熔岩奔涌')
  assert.equal(magmaSnap?.enName, 'Rolling Magma')
  assert.equal(flameWallSnap?.name, '烈焰之墙')
  assert.equal(flameWallSnap?.enName, 'Flame Wall')

  // 场景 B：切到国际服繁体/简体汉化 -> 优先客户端译名，单条未命中（Flame Wall 返回英文）兜底内置中文，且重复调用不重复发 IPC
  setGameLanguageContext({ serverId: 'international', localizationStatus: { mode: 'traditional', mappingState: 'active' } })
  await story.ensureSkillDirectoryReady()
  const callsAfterFirstLocalized = catalogCalls.length
  assert.ok(callsAfterFirstLocalized >= 1)

  await story.ensureSkillDirectoryReady()
  assert.equal(catalogCalls.length, callsAfterFirstLocalized, '同状态重复调用不应重复请求 localization:catalog')

  const act1SkillsTwClient = story.snapshot.chapter.skillGroups.flatMap(g => g.skills)
  assert.equal(act1SkillsTwClient.find(s => s.gemSlug === 'Rolling_Magma')?.name, '熔岩翻騰')
  assert.equal(act1SkillsTwClient.find(s => s.gemSlug === 'Rolling_Magma')?.enName, 'Rolling Magma')
  assert.equal(act1SkillsTwClient.find(s => s.gemSlug === 'Flame_Wall')?.name, '烈焰之墙', '单条客户端词典未命中/多义回退英文时应兜底内置简体中文')

  // 场景 C：已购买勾选在客户端译名与英文/中文之间无缝延续
  story.toggleSkillPurchased({ skillId: magmaSnap.id, gemSlug: 'Rolling_Magma', skillName: '熔岩翻騰' })
  assert.equal(story.snapshot.chapter.skillGroups.flatMap(g => g.skills).find(s => s.gemSlug === 'Rolling_Magma')?.purchased, true)
  // 切换回纯英文客户端后已购标记仍保留
  setGameLanguageContext({ serverId: 'international', localizationStatus: { mode: null, mappingState: 'none' } })
  await story.refreshSkillLocalizationAliases({ force: true })
  assert.equal(story.snapshot.chapter.skillGroups.flatMap(g => g.skills).find(s => s.gemSlug === 'Rolling_Magma')?.name, '熔岩奔涌')
  assert.equal(story.snapshot.chapter.skillGroups.flatMap(g => g.skills).find(s => s.gemSlug === 'Rolling_Magma')?.purchased, true)
})

test('浮窗 SSR 保持紧凑纯中文且悬停 title 提示英文原名，同时跨服已购匹配兼容中/英/slug', async (t) => {
  await ensureSkillCatalogsLoaded()
  const chapters = [{ id: 'c1', name: '第一章', steps: [{ id: 's1', text: '进城买技能' }] }]
  const groups = [{
    id: 'g1',
    name: '主技能',
    skills: [
      { id: 'k1', name: 'Arc', gemId: 'gem:fd0ce5f0949ae6d1', gemSlug: 'Arc', color: 'blue', requiredLevel: 12, kind: 'active' },
      { id: 'k2', name: '秘术增强（辅）', gemId: 'gem:be418e04b65a286b', gemSlug: 'Arcane_Surge_Support', color: 'blue', requiredLevel: 1, kind: 'support' }
    ]
  }]

  // 历史已购记录中存的是英文名 'Arcane Surge Support'，在国际服中文快照下依然精准命中已购
  const snap = buildStorySnapshot(chapters, 's1', groups, {
    serverId: 'international',
    showRequiredLevel: true,
    purchasedSkillKeys: ['Arcane Surge Support']
  })
  const arcItem = snap.chapter.skillGroups[0].skills[0]
  const surgeItem = snap.chapter.skillGroups[0].skills[1]
  assert.equal(arcItem.name, '电弧')
  assert.equal(arcItem.enName, 'Arc')
  assert.equal(arcItem.gemSlug, 'Arc')
  assert.equal('purchased' in arcItem, false)
  assert.equal(surgeItem.name, '秘术增强（辅）')
  assert.equal(surgeItem.enName, 'Arcane Surge Support')
  assert.equal(surgeItem.purchased, true)

  const server = await withViteServer(t)
  const { default: StoryOverlayView } = await server.ssrLoadModule('/src/domains/story/StoryOverlayView.vue')
  const html = load(await renderToString(createSSRApp(StoryOverlayView, {
    previewState: {
      ...snap,
      modules: { story: true, skills: true, currentStepOnly: false },
      timer: { enabled: false, status: 'idle', pauseReason: '', elapsedMs: 0, currentAct: 0, currentActElapsedMs: 0, splitsCount: 0 }
    },
    previewExpandedGroupIds: ['g1']
  })))
  const tags = html('.skill-tag')
  assert.equal(tags.length, 2)
  assert.equal(tags.eq(0).find('.skill-tag-text').text().trim(), '电弧(12)')
  assert.equal(tags.eq(0).attr('title'), '电弧 · Arc（点击标记为已购买）')
  assert.equal(tags.eq(1).find('.skill-tag-text').text().trim(), '秘术增强（辅）(1)')
  assert.equal(tags.eq(1).attr('title'), '秘术增强（辅） · Arcane Surge Support（已购买，点击取消勾选）')
})

test('StoryView 复用 Store 共享词库且清理冗余导入；商城正则纯英文零回归', () => {
  const storyViewSrc = readRepo('src/domains/story/StoryView.vue')
  assert.doesNotMatch(storyViewSrc, /catalogDisplayText/)
  assert.doesNotMatch(storyViewSrc, /useLocalizedCatalog/)
  assert.match(storyViewSrc, /story\.ensureSkillDirectoryReady/)
  assert.match(storyViewSrc, /placeholder="输入中文或英文技能名称"/)

  // 商城正则（VendorRegexPanel）纯英文模式只输出英文正则，不受剧情助手改动影响
  const vendorConfig = createDefaultVendorConfig()
  vendorConfig.common.selectedIds = ['max_life']
  vendorConfig.movement.selectedIds = ['movement_30']
  const enVendor = generateVendorRegex(vendorConfig, 'en', null)
  assert.ok(enVendor.regex.includes('maximum Life') || /life/i.test(enVendor.regex))
  assert.equal(/[\u3400-\u9fff]/.test(enVendor.regex), false, '纯英文国际服商城正则不得混入中文')
})
