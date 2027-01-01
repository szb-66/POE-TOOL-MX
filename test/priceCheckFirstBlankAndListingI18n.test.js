import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createPinia } from 'pinia'
import { load } from 'cheerio'
import { fileURLToPath } from 'node:url'
import {
  REQUIRED_ENGINE_EXPORTS,
  loadSandboxedAnalysisEngine
} from '../electron/modules/analysisRules/sandbox.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { createListingLocalizer } from '../electron/modules/priceCheck/listingLocalizer.js'
import { buildListingItemPreview } from '../electron/modules/priceCheck/listingPreview.js'
import { PriceCheckOverlayPresentation } from '../electron/modules/priceCheck/presentation.js'
import {
  PRICE_CHECK_OVERLAY_CLOSE_REASONS,
  PriceCheckOverlayFocusSession
} from '../electron/modules/priceCheck/overlayFocus.js'
import { getPriceCheckOverlayBounds } from '../electron/modules/priceCheck/overlayPosition.js'
import { PriceCheckOverlaySizeController } from '../electron/modules/priceCheck/overlaySize.js'
import { createLoadAwarePublisher } from '../electron/modules/window/loadAwarePublisher.js'
import {
  WINDOW_TITLES,
  createOverlayWindowOptions,
  lockWindowTitle
} from '../electron/modules/window/createAppWindow.js'
import { loadInternationalTradeCatalog } from '../electron/modules/priceCheck/catalog.js'

const readRepoFile = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function createOverlayHarness() {
  const instances = []
  class FakeBrowserWindow extends EventEmitter {
    constructor(options = {}) {
      super()
      this.options = options
      this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 480, height: options.height ?? 640 }
      this.visible = Boolean(options.show ?? false)
      this.opacity = options.opacity ?? 1
      this.focusable = options.focusable ?? true
      this.destroyed = false
      this.crashed = false
      this.webContents = Object.assign(new EventEmitter(), {
        sent: [],
        send: (...args) => this.webContents.sent.push(args),
        isLoadingMainFrame: () => false,
        isDestroyed: () => this.destroyed,
        isCrashed: () => this.crashed,
        setBackgroundThrottling: () => {}
      })
      instances.push(this)
    }
    setTitle() {}
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    setFocusable(value) { this.focusable = value }
    setOpacity(value) { this.opacity = value }
    setMinimumSize() {}
    setMaximumSize() {}
    getBounds() { return { ...this.bounds } }
    setBounds(next) { this.bounds = { ...this.bounds, ...next } }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    showInactive() { this.visible = true }
    hide() { this.visible = false; this.emit('hide') }
    focus() {}
    loadURL() { return Promise.resolve() }
    loadFile() { return Promise.resolve() }
    destroy() {
      if (this.destroyed) return
      this.destroyed = true
      this.visible = false
      this.emit('closed')
    }
  }

  const overlaySource = readRepoFile('electron/modules/priceCheck/overlay.js')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\n/gm, '')
    .replace(/^const moduleDir = .*$/m, "const moduleDir = '.'")
    .replace('export class', 'class')
    .replace(/^export \{[^}]+\}\s*$/gm, '')

  const display = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
  const Manager = vm.runInNewContext(`${overlaySource}\nPriceCheckOverlayManager`, {
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getCursorScreenPoint: () => ({ x: 400, y: 400 }),
      getDisplayNearestPoint: () => display
    },
    path,
    process: { ...process, env: {} },
    setTimeout,
    clearTimeout,
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
    structuredClone,
    createLoadAwarePublisher,
    PriceCheckOverlayPresentation,
    PriceCheckOverlayFocusSession,
    PRICE_CHECK_OVERLAY_CLOSE_REASONS,
    PriceCheckOverlaySizeController,
    getPriceCheckOverlayBounds,
    cursorInsideBounds: () => false,
    hasLeftPriceCheckIntent: () => false,
    loadPriceCheckOverlaySize: () => null,
    savePriceCheckOverlaySize: () => {},
    WINDOW_TITLES,
    createOverlayWindowOptions,
    lockWindowTitle
  })
  return { manager: new Manager({ renderTimeoutMs: 1500 }), instances }
}

function buildSampleDictionaryEntries() {
  return [
    { kind: 'dat', table: 'passiveskills', id: 'AscendancyOccultist7', field: 'Name', en: 'Profane Bloom', cn: '秽言亡语', tw: '穢言亡語' },
    { kind: 'dat', table: 'passiveskills', id: 'NotableWhispers', field: 'Name', en: 'Whispers of Doom', cn: '灭世之语', tw: '滅世之語' },
    { kind: 'dat', table: 'passiveskills', id: 'KeystoneCI', field: 'Name', en: 'Chaos Inoculation', cn: '异灵之体', tw: '異靈之體' },
    { kind: 'dat', table: 'words', id: 'hash:ff1', field: 'Text2', en: 'Forbidden Flesh', cn: '禁断之肉', tw: '禁忌血肉' },
    { kind: 'dat', table: 'words', id: 'hash:ff2', field: 'Text2', en: 'Forbidden Flame', cn: '禁断之火', tw: '禁忌烈焰' },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Jewels/JewelInt', field: 'Name', en: 'Cobalt Jewel', cn: '钴蓝珠宝', tw: '鈷藍珠寶' },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Jewels/JewelStr', field: 'Name', en: 'Crimson Jewel', cn: '赤红珠宝', tw: '赤紅珠寶' },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Armours/BodyArmours/BodyInt16', field: 'Name', en: 'Vaal Regalia', cn: '瓦尔法衣', tw: '瓦爾法衣' },
    { kind: 'dat', table: 'baseitemtypes', id: 'Metadata/Items/Flasks/FlaskUtility6', field: 'Name', en: 'Quicksilver Flask', cn: '水银药剂', tw: '水銀藥劑' },
    { kind: 'dat', table: 'activeskills', id: 'aspect_spider', field: 'DisplayedName', en: 'Aspect of the Spider', cn: '蛛之势', tw: '蛛之勢' },
    { kind: 'dat', table: 'grantedeffects', id: 'SupportHypothermia', field: 'SupportName', en: 'Hypothermia Support', cn: '急冻（辅）', tw: '急凍輔助' },
    { kind: 'dat', table: 'elderguardians', id: 'Eradicator', field: 'Name', en: 'The Eradicator', cn: '裂界守卫：寂灭', tw: '裂界守衛：寂滅' },
    { kind: 'dat', table: 'clientstrings', id: 'StatDescripotionTreeExpansionJewelGrantedSmallStat', field: 'Text', en: 'Added Small Passive Skills grant: {0}', cn: '增加的小天赋获得：{0}', tw: '附加的小型天賦給予：{0}' },
    { kind: 'dat', table: 'clientstrings', id: 'ModGrantsSupportEffectWithLevel', field: 'Text', en: 'Socketed Gems are Supported by Level {1} {0}', cn: '镶嵌的宝石被 {1} 级 {0} 辅助', tw: '插槽中的寶石被等級 {1} 的 {0} 輔助' },
    { kind: 'dat', table: 'clientstrings', id: 'ModGrantsEffectWithLevel', field: 'Text', en: 'Grants Level {1} {0}', cn: '赋予 {1} 级 {0}', tw: '賦予等級 {1} 的 {0}' },
    { kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd', id: 'unique_jewel_grants_notable_hash_part_2', field: 'variant:0', en: 'Allocates {0} if you have the matching modifier on Forbidden Flame', cn: '禁断之火上有匹配的词缀则配置 {0}', tw: '若禁忌烈焰上有符合的詞綴，配置 {0}' },
    { kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd', id: 'unique_jewel_grants_notable_hash_part_1', field: 'variant:0', en: 'Allocates {0} if you have the matching modifier on Forbidden Flesh', cn: '禁断之肉上有匹配的词缀则配置 {0}', tw: '若禁忌血肉上有符合的詞綴，配置 {0}' },
    { kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd', id: 'mod_granted_passive_hash', field: 'variant:0', en: 'Allocates {0}', cn: '配置 {0}', tw: '配置 {0}' },
    { kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd', id: 'local_affliction_notable_chilling_presence', field: 'variant:0', en: '1 Added Passive Skill is Chilling Presence', cn: '其中 1 个增加的天赋为惊寒降临', tw: '1 個附加天賦為冰緩光環' },
    { kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd', id: 'local_unique_jewel_disconnected_passives_can_be_allocated_around_keystone_hash', field: 'variant:0', en: 'Passive Skills in Radius of {0} can be Allocated\nwithout being connected to your tree\nPassage', cn: '{}范围内的天赋无需连接天赋树即可配置', tw: '範圍內 {} 的天賦無需連接天賦樹即可配置' },
    { kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd', id: 'base_maximum_life', field: 'variant:0', en: '{0:+d} to maximum Life', cn: '{0:+d} 最大生命', tw: '{0:+d} 最大生命' },
    { kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd', id: 'chaos_damage_+%', field: 'variant:0', en: '{0}% increased Chaos Damage', cn: '混沌伤害提高 {0}%', tw: '增加 {0}% 混沌傷害' },
    { kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd', id: 'all_elemental_resistances_%', field: 'variant:0', en: '{0:+d}% to All Elemental Resistances', cn: '所有元素抗性 {0:+d}%', tw: '{0:+d}% 全部元素抗性' },
    { kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd', id: 'base_movement_velocity_+%', field: 'variant:0', en: '{0}% increased Movement Speed', cn: '移动速度加快 {0}%', tw: '增加 {0}% 移動速度' },
    { kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd', id: 'base_cannot_be_frozen', field: 'variant:0', en: 'Cannot be Frozen', cn: '无法被冰冻', tw: '不能被冰凍' },
    // 故意制造 monster_stat_descriptions 冲突条目（模拟真实 177k 词库中导致旧 resolver 返回英文的场景）
    { kind: 'stat', table: 'metadata/statdescriptions/monster_stat_descriptions.csd', id: 'base_avoid_freeze_%', field: 'variant:1', en: 'Cannot be Frozen', cn: '免疫冰冻', tw: '不會被冰凍' },
    { kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd', id: 'veiled_prefix', field: 'variant:0', en: 'Veiled Prefix', cn: '隐匿前缀', tw: '隱匿前綴' },
    { kind: 'stat', table: 'metadata/statdescriptions/stat_descriptions.csd', id: 'map_elder_boss_variation', field: 'variant:0', en: 'Map is occupied by {0}', cn: '地图被{0}占据', tw: '地圖被{0}佔據' }
  ]
}

test('问题一回归：重启冷态首次直驱查价期间后台 refreshCatalog 完成，绝不中止查询或将浮窗清空变黑', async () => {
  const { manager, instances } = createOverlayHarness()
  const { catalog, status } = await loadInternationalTradeCatalog({})
  assert.equal(catalog.locale, 'en')
  let resolveRefresh
  let resolveSearch
  let searchAborted = false
  let cacheCleared = 0

  const client = {
    server: { id: 'international', label: '国际服', origin: 'https://www.pathofexile.com' },
    clearCache() { cacheCleared += 1 },
    async search(_league, _query, { signal } = {}) {
      signal?.addEventListener('abort', () => { searchAborted = true })
      return new Promise((resolve, reject) => {
        resolveSearch = resolve
        signal?.addEventListener('abort', () => reject(new DOMException('查询已取消', 'AbortError')))
      })
    },
    async fetch() {
      return {
        result: [{
          id: 'listing-first-1',
          listing: { price: { amount: 340, currency: 'divine' }, account: { name: 'Fiore#7965', online: {} } },
          item: {
            frameType: 3,
            name: 'Forbidden Flesh',
            typeLine: 'Cobalt Jewel',
            baseType: 'Cobalt Jewel',
            ilvl: 86,
            corrupted: true,
            explicitMods: ['Allocates Profane Bloom if you have the matching modifier on Forbidden Flame']
          }
        }]
      }
    }
  }

  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'Tester' }) },
    client,
    catalog,
    catalogStatus: status,
    overlay: manager,
    catalogRefresher: () => new Promise((resolve) => { resolveRefresh = resolve }),
    captureClipboard: async () => [
      'Item Class: Jewels',
      'Rarity: Unique',
      'Forbidden Flesh',
      'Cobalt Jewel',
      '--------',
      'Item Level: 86',
      '--------',
      'Corrupted'
    ].join('\n'),
    localizationProvider: () => buildSampleDictionaryEntries(),
    localizationRevisionProvider: () => 'rev-test-1'
  })

  // 1. 重启后 updateRuntime 预热浮窗并同步快捷键/汇率：不得在未查价时拼出无 status 的半成品快照
  service.updateRuntime({ enabled: true, league: 'Covens', shortcut: 'Ctrl+D', queryImmediately: true })
  assert.equal(instances.length, 1)
  assert.equal(manager.getState(), null, '停泊冷态下 updateRuntime 不应制造半成品快照')
  assert.equal(manager.isActiveSession(), false)

  // 模拟预热窗口就绪并完成初始挂载
  const win = instances[0]
  win.emit('ready-to-show')
  await new Promise((r) => setTimeout(r, 30))
  manager.markRendered(win.webContents, null)
  assert.equal(manager.rendererMounted, true)

  // 2. 启动后台 refreshCatalog（模拟 10.75MB 国际服目录正在后台下载刷新）
  const refreshPromise = service.refreshCatalog()
  assert.equal(manager.getState(), null, '后台 refreshCatalog 启动时也不应污染停泊态快照')

  // 3. 用户重启后首次按 Ctrl+D 查价：先弹出 parsing 骨架，随后进入 loading 查询态
  const direct = service.triggerHotkeyCapture()
  assert.equal(direct.handled, true)
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(manager.isActiveSession(), true)
  assert.equal(manager.getState()?.status, 'loading')

  // 4. 关键竞态点：首次查价 loading 进行中，后台 refreshCatalog 刚好完成！
  resolveRefresh({
    catalog: structuredClone(catalog),
    status: { ...status, provider: 'official', gameVersion: 'live', loading: false, warning: '' }
  })
  await refreshPromise

  assert.equal(searchAborted, false, '后台目录刷新不得中止正在进行的首次查价')
  assert.ok(cacheCleared >= 1, '仍应清理旧交易缓存以便后续使用新目录')
  assert.equal(manager.isActiveSession(), true, '可见查价浮窗不得被清空或关闭')
  assert.equal(manager.getState()?.status, 'loading', '浮窗状态不得被覆写成 idle')
  assert.equal(manager.getState()?.catalog?.gameVersion, 'live', '最新目录状态应同步到当前浮窗')

  // 5. 首次查价完成：完整展示 status: ready、模型与挂单结果，绝不变空
  resolveSearch({ id: 'q_first_ok', total: 1, result: ['listing-first-1'] })
  const checkResult = await direct.promise
  assert.equal(checkResult?.result?.listings?.length, 1)
  const finalState = manager.getState()
  assert.equal(finalState?.status, 'ready')
  assert.ok(finalState?.model)
  assert.equal(finalState?.result?.listings?.length, 1)
  assert.equal(finalState?.shortcut, 'Ctrl+D')
  assert.ok(manager.getPresentation()?.version >= 3)

  // 6. 防御兜底：若活动会话期间意外收到 update({ status: 'idle' })，应安全停泊关闭而非留下顶栏+黑屏空窗
  manager.update({ status: 'idle' })
  assert.equal(manager.isActiveSession(), false)
  assert.equal(manager.getState(), null)
  const lastResetFrame = win.webContents.sent.at(-1)
  assert.equal(lastResetFrame?.[1]?.status, 'idle')
  assert.equal(lastResetFrame?.[2]?.reset, true)
})

test('重载生命周期回归：did-start-loading/主框架非页内导航立即复位握手态、隐藏未就绪窗口，并在异步路由挂载后自动补推快照', async () => {
  const { manager, instances } = createOverlayHarness()
  manager.prepare()
  const win = instances[0]
  let loadingMainFrame = false
  win.webContents.isLoadingMainFrame = () => loadingMainFrame

  win.emit('ready-to-show')
  await new Promise((r) => setTimeout(r, 25))
  manager.markRendered(win.webContents, null)
  assert.equal(manager.ready, true)
  assert.equal(manager.rendererMounted, true)

  // 1. 正常展示「信念之砧」
  manager.create({
    status: 'ready',
    league: 'S31赛季',
    model: { identity: { name: '信念之砧', type: '琥珀护身符' } }
  }, { reposition: false })
  assert.equal(win.isVisible(), false, '未收到渲染握手前不提前揭幕')
  assert.equal(manager.markRendered(win.webContents, manager.displayGeneration), true)
  assert.equal(win.isVisible(), true)
  assert.equal(manager.presentation.isInteractive(), true)

  // 2. 页内 hash 导航（isInPlace=true）和子帧导航（isMainFrame=false）不得误复位握手态
  win.webContents.emit('did-start-navigation', {}, 'http://localhost/#other', true, true)
  win.webContents.emit('did-start-navigation', {}, 'about:blank', false, false)
  assert.equal(manager.rendererMounted, true)
  assert.equal(manager.contentRendered, true)
  assert.equal(win.isVisible(), true)

  // 3. 主框架重载（Vite 热刷新）触发 did-start-loading：必须立即复位标志位并安全隐藏窗口，不把空窗留在屏幕上
  loadingMainFrame = true
  win.webContents.sent.length = 0
  win.webContents.emit('did-start-loading')
  assert.equal(manager.rendererMounted, false)
  assert.equal(manager.contentRendered, false)
  assert.equal(manager.loadingRendered, false)
  assert.equal(win.isVisible(), false, '重载期间必须先安全隐藏等待新挂载')

  // 4. 重载进行中用户发起新查价（带 immediateReveal: true）：绝不得揭幕正在加载的空窗
  manager.create({
    status: 'parsing',
    league: 'S31赛季',
    preview: { title: '点金石', subtitle: '可堆叠通货' }
  }, { reposition: true, immediateReveal: true })
  assert.equal(win.isVisible(), false, '重载未完成前即使 immediateReveal=true 也绝不揭幕空窗')

  // 5. Chromium 先触发 did-finish-load（异步路由组件尚未挂载 -> 这次推送会丢失），随后新挂载组件发送 markRendered(contents, null)
  loadingMainFrame = false
  win.webContents.emit('did-finish-load')
  const countAfterFinishLoad = win.webContents.sent.length
  assert.equal(countAfterFinishLoad, 1, 'did-finish-load 触发一次推送（实际运行中懒加载路由可能尚未监听）')
  assert.equal(win.isVisible(), false)

  // 6. 新挂载 Vue 组件发送首次挂载握手 markRendered(contents, null)：主进程检测到仍有未确认活动快照，必须主动补推一次！
  assert.equal(manager.markRendered(win.webContents, null), false)
  assert.equal(manager.rendererMounted, true)
  assert.equal(win.webContents.sent.length, countAfterFinishLoad + 1, '首次挂载握手到达后主进程必须主动补推活动快照')
  assert.equal(win.webContents.sent.at(-1)?.[1]?.preview?.title, '点金石')
  assert.equal(win.isVisible(), false, '补推后仍须等待渲染层确认当前 displayGeneration')

  // 7. 渲染层渲染完成回传匹配 displayGeneration -> 窗口立刻正常显示
  assert.equal(manager.markRendered(win.webContents, manager.displayGeneration), true)
  assert.equal(win.isVisible(), true)
  assert.equal(manager.presentation.isInteractive(), true)
  manager.destroy()
})

test('问题二回归：宿主侧 listingLocalizer 覆盖禁断之火/肉、涂油、星团、技能/辅助、冲突词缀与属性汉化，且兼容旧云端规则沙箱与 loadMore', async () => {
  const entries = buildSampleDictionaryEntries()
  const localizer = createListingLocalizer(entries)

  // 1. 核心枚举/占位符/冲突词缀精准译出简体中文
  assert.equal(
    localizer.localizeMod('Allocates Profane Bloom if you have the matching modifier on Forbidden Flame', { locale: 'cn' }),
    '禁断之火上有匹配的词缀则配置 秽言亡语'
  )
  assert.equal(
    localizer.localizeMod('Allocates Profane Bloom if you have the matching modifier on Forbidden Flesh', { locale: 'cn' }),
    '禁断之肉上有匹配的词缀则配置 秽言亡语'
  )
  assert.equal(
    localizer.localizeMod('Allocates Whispers of Doom', { locale: 'cn' }),
    '配置 灭世之语'
  )
  assert.equal(
    localizer.localizeMod('Added Small Passive Skills grant: 12% increased Chaos Damage', { locale: 'cn' }),
    '增加的小天赋获得：混沌伤害提高 12%'
  )
  assert.equal(
    localizer.localizeMod('Added Small Passive Skills also grant: +4% to All Elemental Resistances', { locale: 'cn' }),
    '增加的小天赋还获得：所有元素抗性 +4%'
  )
  assert.equal(
    localizer.localizeMod('1 Added Passive Skill is Chilling Presence', { locale: 'cn' }),
    '其中 1 个增加的天赋为惊寒降临'
  )
  assert.equal(
    localizer.localizeMod('Socketed Gems are Supported by Level 20 Hypothermia', { locale: 'cn' }),
    '镶嵌的宝石被 20 级 急冻 辅助'
  )
  assert.equal(
    localizer.localizeMod('Grants Level 20 Aspect of the Spider Skill', { locale: 'cn' }),
    '赋予 20 级 蛛之势技能'
  )
  assert.equal(
    localizer.localizeMod('Cannot be Frozen', { locale: 'cn' }),
    '无法被冰冻',
    '主 stat_descriptions 优先级应高于 monster_stat_descriptions，不再因歧义退回英文'
  )
  assert.equal(
    localizer.localizeMod('Passive Skills in Radius of Chaos Inoculation can be Allocated\nwithout being connected to your tree', { locale: 'cn' }),
    '异灵之体范围内的天赋无需连接天赋树即可配置'
  )
  assert.equal(localizer.localizeBaseType('Superior Vaal Regalia', { locale: 'cn' }), '精良的瓦尔法衣')
  assert.equal(localizer.localizeBaseType('Blighted Map (Tier 16)', { locale: 'cn' }), '菌潮地图（16阶）')

  // 2. 挂单预览完整覆盖 utility / veiled / enchant / implicit / fractured / explicit / crafted 及属性行
  const preview = buildListingItemPreview({
    id: 'listing-multi',
    listing: { price: { amount: 20, currency: 'divine' } },
    item: {
      frameType: 2,
      name: 'Blight Charm',
      typeLine: 'Quicksilver Flask',
      baseType: 'Quicksilver Flask',
      ilvl: 85,
      enchantMods: ['Allocates Whispers of Doom'],
      utilityMods: ['40% increased Movement Speed'],
      explicitMods: ['+92 to maximum Life', 'Cannot be Frozen'],
      veiledMods: ['Veiled Prefix'],
      extended: {
        category: 'flasks',
        mods: {
          explicit: [
            { name: 'Athlete', tier: 'P1', magnitudes: [{ hash: 'explicit.stat_3299347043', min: '80', max: '99' }] }
          ]
        },
        hashes: {
          explicit: [
            ['explicit.stat_3299347043', [0]],
            ['explicit.stat_cannot_freeze', []]
          ]
        }
      }
    }
  }, {
    serverMode: 'international',
    language: 'cn',
    listingLocalizer: localizer
  })
  assert.equal(preview.typeLine, '水银药剂')
  assert.equal(preview.modGroups.find((g) => g.type === 'enchant')?.mods[0]?.text, '配置 灭世之语')
  assert.equal(preview.modGroups.find((g) => g.type === 'utility')?.mods[0]?.text, '移动速度加快 40%')
  assert.equal(preview.modGroups.find((g) => g.type === 'explicit')?.mods[0]?.inlineText, '+92(80-99) 最大生命')
  assert.equal(preview.modGroups.find((g) => g.type === 'explicit')?.mods[1]?.text, '无法被冰冻')
  assert.equal(preview.modGroups.find((g) => g.type === 'veiled')?.mods[0]?.text, '隐匿前缀')

  // 3. 模拟宿主激活旧版云端规则沙箱（旧 resolver.localize 无法翻译 Forbidden Flame 与 Cannot be Frozen）
  //    验证查价首页与 loadMore 分页均由宿主侧 listingLocalizer 100% 汉化生效
  const stubs = REQUIRED_ENGINE_EXPORTS.map((name) => `${name}: () => null`).join(',\n')
  const legacyCloudCode = `
    globalThis.__ANALYSIS_ENGINE__ = {
      ENGINE_API_VERSION: 1,
      ${stubs},
      sanitizePriceCheckOptions: (opts) => ({ status: 'available', listed: 'any', currency: 'any', collapseListings: false, initialSelection: 'auto', ...(opts || {}) }),
      sanitizePriceCheckModel: (m) => m,
      buildOfficialTradeQuery: () => ({ query: { status: { option: 'available' }, stats: [{ type: 'and', filters: [] }] }, sort: { price: 'asc' } }),
      createLocalizationDictionary: () => ({
        // 模拟旧云端规则 20261220-1252：遇到禁断之火/冲突词缀直接退回英文原文
        localize: (text) => text,
        resolve: (text) => ({ text, localized: false, lineMappings: [] })
      }),
      applyGameTextPresentation: (model) => {
        model.presentation = { language: 'cn', texts: { 'Forbidden Flesh': '禁断之肉', 'Cobalt Jewel': '钴蓝珠宝' } }
        return model
      }
    };
  `
  const sandboxedEngine = loadSandboxedAnalysisEngine({ code: legacyCloudCode, timeoutMs: 120, heavyTimeoutMs: 400 })
  const rulesProxy = {
    call: (method, ...args) => sandboxedEngine[method](...args),
    getVersionSummary: () => ({ source: 'cloud', releaseId: '20261220-1252', ruleSeq: 2026122012, gameVersion: '3.30.0' })
  }

  const page1Ids = Array.from({ length: 10 }, (_, idx) => `p1-${idx}`)
  const page2Ids = ['p2-0']
  const makeEntry = (id, name, typeLine, mods) => ({
    id,
    listing: { price: { amount: 340, currency: 'divine' }, account: { name: `Seller_${id}`, online: {} } },
    item: { frameType: 3, name, typeLine, baseType: typeLine, ilvl: 86, corrupted: true, explicitMods: mods }
  })
  const entryMap = new Map([
    ...page1Ids.map((id) => [id, makeEntry(id, 'Forbidden Flesh', 'Cobalt Jewel', ['Allocates Profane Bloom if you have the matching modifier on Forbidden Flame'])]),
    ['p2-0', makeEntry('p2-0', 'Forbidden Flame', 'Crimson Jewel', ['Allocates Profane Bloom if you have the matching modifier on Forbidden Flesh', 'Cannot be Frozen'])]
  ])

  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'Tester' }) },
    client: {
      server: { id: 'international', label: '国际服', origin: 'https://www.pathofexile.com' },
      clearCache() {},
      async search() { return { id: 'q_legacy_cloud', total: 11, result: [...page1Ids, ...page2Ids] } },
      async fetch(_qid, ids) { return { result: ids.map((id) => entryMap.get(id)).filter(Boolean) } }
    },
    catalog: { items: [], stats: [], currencyLabels: { chaos: 'Chaos Orb', divine: 'Divine Orb' } },
    catalogStatus: { provider: 'official', gameVersion: 'live', counts: { stats: 18459 } },
    analysisRules: rulesProxy,
    localizationProvider: () => entries,
    localizationRevisionProvider: () => 'rev-cloud-compat'
  })
  service.updateRuntime({ enabled: true, league: 'Covens', shortcut: 'Ctrl+D' })

  const sampleModel = {
    item: { rarity: '传奇', name: 'Forbidden Flesh', baseType: 'Cobalt Jewel', category: '珠宝', itemLevel: 86 },
    identity: { name: 'Forbidden Flesh', type: 'Cobalt Jewel', category: 'jewel' },
    facts: { identified: true, corrupted: true },
    stats: []
  }

  const firstPage = await service.check({ model: sampleModel, league: 'Covens', execute: true, queryImmediately: true })
  assert.equal(firstPage.result.listings.length, 10)
  assert.equal(firstPage.result.listings[0].itemPreview.name, '禁断之肉')
  assert.equal(firstPage.result.listings[0].itemPreview.typeLine, '钴蓝珠宝')
  assert.equal(
    firstPage.result.listings[0].itemPreview.modGroups[0].mods[0].text,
    '禁断之火上有匹配的词缀则配置 秽言亡语',
    '旧云端规则 20261220-1252 下首屏挂单悬停词缀也必须 100% 汉化'
  )

  const afterLoadMore = await service.loadMore()
  assert.equal(afterLoadMore.result.listings.length, 11)
  const secondPageListing = afterLoadMore.result.listings[10]
  assert.equal(secondPageListing.itemPreview.name, '禁断之火')
  assert.equal(secondPageListing.itemPreview.typeLine, '赤红珠宝')
  assert.equal(secondPageListing.itemPreview.modGroups[0].mods[0].text, '禁断之肉上有匹配的词缀则配置 秽言亡语')
  assert.equal(secondPageListing.itemPreview.modGroups[0].mods[1].text, '无法被冰冻')
})

test('前端浮窗回归：非 reset 的 idle 帧不会清空主体，可见空屏具备自愈兜底且无 model/error 降级态渲染兜底占位而非黑屏', async () => {
  const overlayVueSource = readRepoFile('src/domains/priceCheck/PriceCheckOverlayView.vue')
  assert.match(overlayVueSource, /snapshotVersion < latestSnapshotVersion/)
  assert.match(overlayVueSource, /snapshot\?\.status === 'idle' && !isExplicitReset/)
  assert.match(overlayVueSource, /若未自动刷新，请回到游戏重新按查价快捷键重试/)
  assert.match(overlayVueSource, /scheduleVisibleIdleSelfHeal/)
  assert.match(overlayVueSource, /overlay-empty-fallback/)
  assert.match(overlayVueSource, /visibilitychange/)

  const rootDir = fileURLToPath(new URL('..', import.meta.url))
  const server = await createServer({
    configFile: false,
    root: rootDir,
    logLevel: 'silent',
    plugins: [vue()],
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { '@': path.resolve(rootDir, 'src') } },
    server: { middlewareMode: true, watch: null },
    appType: 'custom'
  })
  try {
    const { default: PriceCheckOverlayView } = await server.ssrLoadModule('/src/domains/priceCheck/PriceCheckOverlayView.vue')
    const { default: ListingItemPreviewCard } = await server.ssrLoadModule('/src/domains/priceCheck/ListingItemPreviewCard.vue')

    // 1. 降级无 model 的非 idle 快照必须渲染兜底提示，不允许仅剩顶栏主体全空
    const degradedApp = createSSRApp(PriceCheckOverlayView, {
      previewMode: true,
      previewState: {
        status: 'loading',
        shortcut: 'Ctrl+D',
        dcRate: { value: 232.9, source: 'poe.ninja' },
        catalog: { provider: 'official', gameVersion: 'live', counts: { stats: 18459 } }
      }
    }).use(createPinia())
    for (const name of ['el-icon', 'el-select', 'el-option', 'el-input-number']) {
      degradedApp.component(name, { render() { return h('div', this.$slots.default?.()) } })
    }
    const degradedHtml = await renderToString(degradedApp)
    const $degraded = load(degradedHtml)
    assert.ok($degraded('.parsing-skeleton').length >= 1, '无 model 非 idle 状态必须渲染兜底加载面板')
    assert.match($degraded.text(), /正在加载查价内容/)

    // 2. 挂单悬浮详情卡渲染禁断之肉中文词缀与 utility/veiled 分组徽标
    const cardApp = createSSRApp({
      render: () => h(ListingItemPreviewCard, {
        language: 'cn',
        preview: {
          rarity: 'unique',
          name: '禁断之肉',
          typeLine: '钴蓝珠宝',
          itemLevel: 86,
          flags: [{ key: 'corrupted', label: '已腐化', tone: 'danger' }],
          modGroups: [
            { type: 'explicit', mods: [{ text: '禁断之火上有匹配的词缀则配置 秽言亡语', segments: [{ text: '禁断之火上有匹配的词缀则配置 秽言亡语' }] }] },
            { type: 'utility', mods: [{ text: '移动速度加快 40%', segments: [{ text: '移动速度加快 40%' }] }] },
            { type: 'veiled', mods: [{ text: '隐匿前缀', segments: [{ text: '隐匿前缀' }] }] }
          ]
        }
      })
    })
    const cardHtml = await renderToString(cardApp)
    const $card = load(cardHtml)
    assert.match($card.text(), /禁断之肉/)
    assert.match($card.text(), /钴蓝珠宝/)
    assert.match($card.text(), /禁断之火上有匹配的词缀则配置 秽言亡语/)
    assert.match($card.text(), /功能/)
    assert.match($card.text(), /隐匿/)

    // 以真实挂单映射输出验收悬浮和固定两种详情，确保可选数据不互相覆盖。
    const renderListing = async (item, inline = false) => {
      const preview = buildListingItemPreview({ item })
      const app = createSSRApp(ListingItemPreviewCard, { preview, inline, pinned: inline })
      return load(await renderToString(app))
    }
    const gloves = {
      frameType: 3, name: '三重扣', typeLine: '网眼手套', ilvl: 85, corrupted: true,
      extended: { ar: 67, es: 14 },
      properties: [{ name: '出售获得通货', values: [['非绑定', 0]] }],
      requirements: [{ name: '等级', values: [['32', 0]] }, { name: '力量', values: [['26', 0]] }],
      implicitMods: [{ description: '+19% 混沌抗性', flags: { corrupted: true } }],
      explicitMods: [
        '该装备的护甲与能量护盾提高 110%',
        { description: '召唤生物有 6% 的几率使敌人受到冻结、感电与点燃', reminderText: ['冰冻说明', '感电说明'] }
      ],
      flavourText: ['元素的奥秘就藏在正三角形中。']
    }
    for (const inline of [true, false]) {
      const $ = await renderListing(gloves, inline)
      const parts = $('section.lpc-section').map((_, el) => $(el).text()).get()
      assert.equal(parts.length, 6)
      assert.match(parts[0], /护甲.*67.*护盾.*14/s)
      assert.match(parts[1], /85.*非绑定.*32.*26/s)
      assert.match(parts[2], /腐化基底属性.*19%/s)
      assert.match(parts[3], /110%.*6%.*冰冻说明.*感电说明/s)
      assert.match(parts[4], /已腐化/)
      assert.match(parts[5], /正三角形/)
      assert.equal($('.lpc-mod-row').last().find('.lpc-reminder').length, 2)
      assert.equal($('.lpc-title-block.double').length, 1)
    }
    const hidden = await renderListing({ ...gloves, identified: false })
    assert.doesNotMatch(hidden.text(), /三重扣|正三角形/)
    assert.equal(hidden('.lpc-title-block').text(), '网眼手套')
    const short = await renderListing({ frameType: 2, name: '钴蓝珠宝', typeLine: '钴蓝珠宝' })
    assert.equal(short('.lpc-title-block').text(), '钴蓝珠宝')
    assert.equal(short('.lpc-section').length, 0)
    for (const [frameType, rarity, name, typeLine, identified, lines] of [
      [3, 'unique', '三重扣', '网眼手套', true, ['三重扣', '网眼手套']],
      [3, 'unique', '隐藏名称', '梦境之锤', false, ['梦境之锤']],
      [2, 'rare', '祸害 防身甲', '夜纹之袍', true, ['祸害 防身甲', '夜纹之袍']],
      [2, 'rare', '隐藏名称', '钴蓝珠宝', false, ['钴蓝珠宝']],
      [1, 'magic', '', '中型星团珠宝', false, ['中型星团珠宝']],
      [0, 'normal', '', '萨姆尼盔', true, ['萨姆尼盔']]
    ]) {
      const $ = await renderListing({ frameType, name, typeLine, identified })
      const title = $('.rarity-' + rarity + ' .lpc-title-block')
      assert.deepEqual(title.children().map((_, el) => $(el).text()).get(), lines)
      assert.equal(title.hasClass('double'), lines.length === 2)
    }

    // 3. P1-2：国际服英文界面挂单详情彻底无中英混杂（品质/孔连/物等/需求/20%品质/已展开/腐化基底/标签）
    const enPreview = buildListingItemPreview({
      id: 'intl-en-full',
      listing: { price: { amount: 12, currency: 'chaos' } },
      item: {
        frameType: 3,
        name: "Ventor's Gamble",
        typeLine: 'Gold Ring',
        baseType: 'Gold Ring',
        ilvl: 85,
        corrupted: true,
        properties: [
          { name: 'Quality', values: [['+15%', 1]], type: 6 },
          { name: 'Account-bound', values: [] }
        ],
        sockets: [
          { group: 0, attr: 'S', sColour: 'R' },
          { group: 0, attr: 'D', sColour: 'G' },
          { group: 0, attr: 'I', sColour: 'B' },
          { group: 0, attr: 'S', sColour: 'R' }
        ],
        requirements: [
          { name: 'Level', values: [['65', 0]], displayMode: 0 },
          { name: 'Str', values: [['80', 0]], displayMode: 0 },
          { name: 'Level {0} in {1}', values: [['2', 0], ['Deception', 0]], displayMode: 3 }
        ],
        implicitMods: [{ description: '+19% to Chaos Resistance', flags: { corrupted: true } }],
        explicitMods: [
          { description: '+48 to maximum Life', reminderText: ['(Life protects you from death)'] }
        ],
        flavourText: ['God blesses those who bless themselves.'],
        extended: { category: 'accessories', ar: 67 }
      }
    }, { serverMode: 'international', language: 'en' })
    const enCardHtml = await renderToString(createSSRApp(ListingItemPreviewCard, {
      preview: enPreview,
      language: 'en',
      inline: true,
      pinned: true
    }))
    const $en = load(enCardHtml)
    const enText = $en.text()
    assert.doesNotMatch(enText, /[\u3400-\u9fff]/u, `英文界面挂单详情不应残留任何中文：${enText}`)
    assert.match(enText, /Quality:\s*\+15%/)
    assert.match(enText, /4 Sockets 4L/)
    assert.match(enText, /Item Level:\s*85/)
    assert.match(enText, /Account-bound/)
    assert.match(enText, /Requires\s+Level\s+65,\s*Str\s+80,\s*Level 2 in Deception/)
    assert.match(enText, /Corrupted implicit/)
    assert.match(enText, /Corrupted/)
    assert.match(enText, /Pinned/)

    // 未腐化英文传奇（含 q20Dust）核验 "20% Quality" 与无中文残留
    const enQ20Preview = buildListingItemPreview({
      id: 'intl-en-q20',
      listing: { price: { amount: 10, currency: 'chaos' } },
      item: {
        frameType: 3,
        name: "Ventor's Gamble",
        typeLine: 'Gold Ring',
        baseType: 'Gold Ring',
        ilvl: 85,
        extended: { category: 'accessories' }
      }
    }, { serverMode: 'international', language: 'en' })
    const $enQ20 = load(await renderToString(createSSRApp(ListingItemPreviewCard, {
      preview: enQ20Preview,
      language: 'en'
    })))
    const enQ20Text = $enQ20.text()
    assert.doesNotMatch(enQ20Text, /[\u3400-\u9fff]/u)
    assert.doesNotMatch(enQ20Text, /Thaumaturgic Dust/)
    assert.match(enQ20Text, /20% Quality/)
    assert.equal($enQ20('.lpc-dust-footer img.lpc-dust-icon').length, 1)
    assert.equal($enQ20('.lpc-dust-footer img.lpc-dust-icon').attr('alt'), 'Thaumaturgic Dust')
    assert.match($enQ20('.lpc-dust-footer img.lpc-dust-icon').attr('src') || '', /thaumaturgic-dust\.png/)
    assert.match($enQ20('.lpc-dust-footer').attr('title') || '', /Thaumaturgic Dust/)
    assert.match($enQ20('.lpc-dust-footer').attr('aria-label') || '', /Thaumaturgic Dust/)
  } finally {
    await server.close()
  }
})

test('盲审定向回归：P1-1/P1-2/P2-1~P2-4 覆盖样式、国际服全字段汉化、边缘回包解析与腐化基底区分', () => {
  // P1-1: .section-heading h3 必须重置透明底色避免遮挡 group.png
  const overlayVue = readRepoFile('src/domains/priceCheck/PriceCheckOverlayView.vue')
  assert.match(overlayVue, /\.section-heading h3\s*\{[^}]*background:\s*transparent/)

  // P2-1 / P2-3 / P2-4: 属性名 <small> 等字号、词缀类型正文区分色、固定展开底标间距与传奇标题提亮
  const cardVue = readRepoFile('src/domains/priceCheck/ListingItemPreviewCard.vue')
  assert.match(cardVue, /\.lpc-stat-item small\s*\{[^}]*font-size:\s*inherit/)
  assert.match(cardVue, /\.mod-type-fractured\s+\.lpc-mod-text\s*\{[^}]*color:\s*#c8b47e/i)
  assert.match(cardVue, /\.mod-type-crafted\s+\.lpc-mod-text\s*\{[^}]*color:\s*#b4c8ff/i)
  assert.match(cardVue, /\.lpc-chip\.pinned-chip\s*\{[^}]*margin:\s*8px 6px 0[^}]*border-top:/s)
  assert.match(cardVue, /\.rarity-unique,\s*\.rarity-uniquefoil\s*\{[^}]*--ink:\s*#df7c2e/i)
  assert.doesNotMatch(cardVue, /--ink:\s*#b45e18/i)

  // P1-2 + P2-2: 词库接入 flavourtext / remindertext / mods::Name / heistjobs / clientstrings
  const localizer = createListingLocalizer([
    ...buildSampleDictionaryEntries(),
    { kind: 'dat', table: 'flavourtext', id: 'UniqueShieldStr13', field: 'Text', en: '"The newcomers warn of doom.\r\nWhy fear the fire?"\r\n- Maxarius', cn: '“新来之人警告毁灭。\r\n为何惧怕火焰？”\r\n— 玛萨留斯', tw: '「新來之人警告毀滅。」' },
    { kind: 'dat', table: 'remindertext', id: 'ReminderTextPoison', field: 'Text', en: '(Poison deals Chaos Damage over time)', cn: '（中毒造成持续混沌伤害）', tw: '（中毒造成持續混沌傷害）' },
    { kind: 'dat', table: 'mods', id: 'LocalIncreasedEvasionRating6', field: 'Name', en: 'Phased', cn: '相位的', tw: '相位的' },
    { kind: 'dat', table: 'mods', id: 'FlaskBuffStunRecoveryWhileHealing', field: 'Name', en: 'of Stiffness', cn: '僵固之', tw: '剛度之' },
    { kind: 'dat', table: 'heistjobs', id: 'Deception', field: 'Name', en: 'Deception', cn: '欺诈', tw: '詐欺' },
    { kind: 'dat', table: 'clientstrings', id: 'ItemDisplayHeistJobRequirement', field: 'Text', en: 'Level {0} in {1}', cn: '{1}（等级{0}）', tw: '等級 {0} 於 {1}' }
  ])

  const intlCnPreview = buildListingItemPreview({
    id: 'intl-cn-full',
    item: {
      frameType: 2,
      name: 'Miracle Band',
      typeLine: 'Vaal Regalia',
      baseType: 'Vaal Regalia',
      ilvl: 86,
      properties: [{ name: '<<set:MS>>Account-bound', values: [] }],
      requirements: [
        { name: 'Level', values: [['68', 0]], displayMode: 0 },
        { name: 'Str', values: [['107', 0]], displayMode: 0 },
        { name: 'Dex', values: [['76', 0]], displayMode: 0 },
        { name: 'Int', values: [['76', 0]], displayMode: 0 },
        { name: 'Class:', values: [['Witch', 0]], displayMode: 0 },
        { name: 'Level {0} in {1}', values: [['2', 0], ['Deception', 0]], displayMode: 3 },
        { name: '欺诈（等级 3）' }
      ],
      explicitMods: [
        {
          description: '+92 to maximum Life',
          domain: 'explicit',
          hash: 'stat.explicit.stat_3299347043',
          reminderText: ['(Poison deals Chaos Damage over time)', 'Unmapped Reminder Note'],
          mods: [
            { name: 'Phased', tier: 'P1', magnitudes: [{ min: '80', max: '99' }] },
            { name: 'of Stiffness', tier: 'S2', magnitudes: [] },
            { name: 'UnmappedAffixName', tier: '', magnitudes: [] }
          ]
        }
      ],
      flavourText: ['"The newcomers warn of doom.', 'Why fear the fire?"', '- Maxarius']
    }
  }, {
    serverMode: 'international',
    language: 'cn',
    listingLocalizer: localizer
  })

  assert.equal(intlCnPreview.bindingText, '账号绑定')
  assert.deepEqual(intlCnPreview.requirements, [
    { name: '等级', value: '68' },
    { name: '力量', value: '107' },
    { name: '敏捷', value: '76' },
    { name: '智慧', value: '76' },
    { name: '职业', value: 'Witch' },
    { name: '欺诈（等级2）', value: '' },
    { name: '欺诈（等级 3）', value: '' }
  ])
  assert.deepEqual(intlCnPreview.flavourText, ['“新来之人警告毁灭。', '为何惧怕火焰？”', '— 玛萨留斯'])
  const mod0 = intlCnPreview.modGroups[0].mods[0]
  assert.deepEqual(mod0.affixNames, ['相位的', '僵固之', 'UnmappedAffixName'])
  assert.deepEqual(mod0.reminders, ['（中毒造成持续混沌伤害）', 'Unmapped Reminder Note'])

  // P2-2: bindingLabel 先经 cleanTradeDisplayText 清洗（处理 <<set:...>> 控制标签）
  const cnBinding1 = buildListingItemPreview({
    item: {
      frameType: 3,
      name: '三重扣',
      typeLine: '网眼手套',
      properties: [{ name: '<<set:MS>>出售获得通货：非绑定' }]
    }
  })
  assert.equal(cnBinding1.bindingText, '出售获得通货：非绑定')

  const cnBinding2 = buildListingItemPreview({
    item: {
      frameType: 3,
      name: '三重扣',
      typeLine: '网眼手套',
      properties: [{ name: '<<set:MS>>出售获得通货', values: [['<<set:MS>>绑定', 0]] }]
    }
  })
  assert.equal(cnBinding2.bindingText, '出售获得通货：绑定')

  // P2-2: corruptedImplicit 多形态识别且绝不误伤已腐化装备上未瓦变的普通基底 / 忆境 / 古灵基底
  const corruptedByDomain = buildListingItemPreview({
    item: {
      frameType: 3, name: '三重扣', typeLine: '网眼手套', corrupted: true,
      implicitMods: [{ description: '+19% 混沌抗性', domain: 'corrupted' }]
    }
  })
  assert.equal(corruptedByDomain.modGroups[0].mods[0].corruptedImplicit, true)

  const corruptedByExtendedTier = buildListingItemPreview({
    item: {
      frameType: 3, name: '三重扣', typeLine: '网眼手套', corrupted: true,
      implicitMods: ['+19% 混沌抗性'],
      extended: {
        mods: { implicit: [{ name: '', tier: 'C1', magnitudes: [{ hash: 'implicit.stat_2923486259', min: '19', max: '29' }] }] },
        hashes: { implicit: [['implicit.stat_2923486259', [0]]] }
      }
    }
  })
  assert.equal(corruptedByExtendedTier.modGroups[0].mods[0].corruptedImplicit, true)

  const corruptedNormalImplicitNotMisclassified = buildListingItemPreview({
    item: {
      frameType: 3, name: '赌神芬多', typeLine: '金光戒指', corrupted: true,
      implicitMods: ['物品稀有度提高 14%'],
      extended: {
        mods: { implicit: [{ name: '', tier: '', magnitudes: [{ hash: 'implicit.stat_3917489142', min: '6', max: '15' }] }] },
        hashes: { implicit: [['implicit.stat_3917489142', [0]]] }
      }
    }
  })
  assert.equal(corruptedNormalImplicitNotMisclassified.modGroups[0].mods[0].corruptedImplicit, undefined)

  const corruptedEldritchNotMisclassified = buildListingItemPreview({
    item: {
      frameType: 2, name: '暗影护手', typeLine: '网眼手套', corrupted: true, searing: true,
      implicitMods: ['火焰抗性 +12%'],
      extended: {
        mods: { implicit: [{ name: 'of the Searing Exarch', tier: 'E1', magnitudes: [] }] },
        hashes: { implicit: [['implicit.stat_3372524247', [0]]] }
      }
    }
  })
  assert.equal(corruptedEldritchNotMisclassified.modGroups[0].mods[0].corruptedImplicit, undefined)

  const corruptedSynthNotMisclassified = buildListingItemPreview({
    item: {
      frameType: 2, name: '忆境之戒', typeLine: '金光戒指', corrupted: true, synthesised: true,
      implicitMods: ['最大生命提高 6%'],
      extended: {
        mods: { implicit: [{ name: 'Synthesised', tier: '', magnitudes: [] }] },
        hashes: { implicit: [['implicit.stat_life', [0]]] }
      }
    }
  })
  assert.equal(corruptedSynthNotMisclassified.modGroups[0].mods[0].corruptedImplicit, undefined)
})

test('挂单详情原生 Alt 样式渲染验收：augmented 蓝值 vs 普通白值、键灰数白、元信息灰斜体与无多余圆点符号', async () => {
  const cardVue = readRepoFile('src/domains/priceCheck/ListingItemPreviewCard.vue')
  // 不再通过伪元素在词缀正文前插入 ◆ 符号
  assert.doesNotMatch(cardVue, /content:\s*['"]◆/)
  // 键灰、普通值白、加成值蓝紫、元信息行灰斜体
  assert.match(cardVue, /\.lpc-prop-value\.is-augmented\s*\{\s*color:\s*#8888ff;/i)
  assert.match(cardVue, /\.lpc-mod-meta\s*\{[^}]*font-style:\s*italic;[^}]*color:\s*#828282;/s)

  const rootDir = fileURLToPath(new URL('..', import.meta.url))
  const server = await createServer({
    configFile: false,
    root: rootDir,
    logLevel: 'silent',
    plugins: [vue()],
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { '@': path.resolve(rootDir, 'src') } },
    server: { middlewareMode: true, watch: null },
    appType: 'custom'
  })
  try {
    const { default: ListingItemPreviewCard } = await server.ssrLoadModule('/src/domains/priceCheck/ListingItemPreviewCard.vue')
    const preview = buildListingItemPreview({
      item: {
        frameType: 2,
        name: '祸害 防身甲',
        typeLine: '夜纹之袍',
        baseType: '夜纹之袍',
        ilvl: 85,
        properties: [
          { name: '品质', values: [['+24%', 1]], type: 6 },
          { name: '能量护盾', values: [['699', 1]], type: 18 },
          { name: '护甲', values: [['244', 0]], type: 16 },
          { name: '出售获得通货', values: [['非绑定', 0]] }
        ],
        requirements: [
          { name: '等级', values: [['78', 0]] },
          { name: '智慧', values: [['254', 0]] }
        ],
        explicitMods: [
          {
            description: '+45% 火焰抗性',
            domain: 'explicit',
            hash: 'stat.explicit.stat_fire',
            mods: [{ name: '岩浆之', tier: 'S2', tags: ['elemental', 'fire', 'resistance'], magnitudes: [{ min: '42', max: '45' }] }]
          },
          {
            description: '该装备的能量护盾提高 96%',
            domain: 'explicit',
            hash: 'stat.explicit.stat_es',
            mods: [{ name: '坚不可摧的', tier: 'P2', tags: ['defences', 'energy_shield'], magnitudes: [{ min: '92', max: '100' }] }]
          },
          {
            description: '+131 最大生命',
            flags: { fractured: true },
            domain: 'fractured',
            hash: 'stat.fractured.stat_life',
            mods: [{ name: '丰饶的', tier: 'P4', tags: ['life'], magnitudes: [{ min: '130', max: '144' }] }]
          },
          {
            description: '晕眩回复和格挡回复提高 26%',
            domain: 'explicit',
            hash: 'stat.explicit.stat_stun',
            mods: [{ name: '玉皮之', tier: 'S1', tags: [], magnitudes: [{ min: '26', max: '28' }] }]
          }
        ],
        extended: { es: 699, ar: 244 }
      }
    }, { serverMode: 'cn', language: 'cn' })

    const html = await renderToString(createSSRApp(ListingItemPreviewCard, {
      preview,
      language: 'cn',
      matchedStatIds: new Set(['fractured.stat_life'])
    }))
    const $ = load(html)

    // 品质与能量护盾为 augmented 蓝值，护甲为普通白值
    assert.equal($('.lpc-chip.quality b.is-augmented').text().trim(), '+24%')
    const statItems = $('.lpc-stat-item')
    assert.equal(statItems.eq(0).find('small').text().trim(), '护甲:')
    assert.equal(statItems.eq(0).find('b').hasClass('is-augmented'), false)
    assert.equal(statItems.eq(0).find('b').text().trim(), '244')
    assert.equal(statItems.eq(1).find('small').text().trim(), '能量护盾:')
    assert.equal(statItems.eq(1).find('b').hasClass('is-augmented'), true)
    assert.equal(statItems.eq(1).find('b').text().trim(), '699')

    // 物等 / 绑定 / 需求键灰数白
    assert.match($('.lpc-meta-section').text(), /物品等级:\s*85/)
    assert.equal($('.lpc-binding-row .lpc-prop-label').text().trim(), '出售获得通货:')
    assert.equal($('.lpc-binding-row .lpc-prop-value').text().trim(), '非绑定')
    assert.match($('.lpc-req-row').text().replace(/\s+/g, ' ').trim(), /^需求 等级 78, 254 智慧$/)

    // 渲染顺序严格前缀在前、后缀在后，且破裂词缀带 mod-type-fractured 类
    const metas = $('.lpc-mod-meta').map((_, el) => $(el).text().trim()).get()
    assert.deepEqual(metas, [
      '破碎的 前缀属性 "丰饶的" (等阶: 4) — 生命',
      '前缀属性 "坚不可摧的" (等阶: 2) — 防御, 能量护盾',
      '后缀属性 "岩浆之" (等阶: 2) — 元素, 火焰, 抗性',
      '后缀属性 "玉皮之" (等阶: 1)'
    ])
    assert.equal($('.lpc-mod-row').eq(0).hasClass('mod-type-fractured'), true)
    assert.equal($('.lpc-mod-row').eq(0).hasClass('is-matched'), true)

    // 复合多行词缀（如地图前缀「坚定不移的」、后缀「生锈之」）仅渲染一次词缀头，下方连续列出全部行
    const mapPreview = buildListingItemPreview({
      item: {
        frameType: 2,
        name: '凶险的轴承',
        typeLine: '地图 (16阶)',
        baseType: '地图',
        ilvl: 85,
        corrupted: true,
        implicitMods: ['该区域内的传奇怪物掉落腐化物品'],
        explicitMods: [
          {
            description: '玩家的护甲总降 30%',
            domain: 'explicit',
            hash: 'stat.explicit.stat_less_armour',
            mods: [{ name: '生锈之', tier: 'S1', level: 1, magnitudes: [{ min: '30', max: '30' }] }]
          },
          {
            description: '怪物生命总增 26%',
            domain: 'explicit',
            hash: 'stat.explicit.stat_monster_life',
            mods: [{ name: '坚定不移的', tier: 'P1', level: 1, magnitudes: [{ min: '25', max: '30' }] }]
          },
          {
            description: '怪物免疫晕眩',
            domain: 'explicit',
            hash: 'stat.explicit.stat_monster_stun',
            mods: [{ name: '坚定不移的', tier: 'P1', level: 1, magnitudes: [{ min: '1', max: '1' }] }]
          },
          {
            description: '怪物造成的 102% 额外物理伤害视为火焰伤害',
            domain: 'explicit',
            hash: 'stat.explicit.stat_phys_fire',
            mods: [{ name: '燃烧的', tier: 'P1', level: 1, magnitudes: [{ min: '90', max: '110' }] }]
          },
          {
            description: '玩家的格挡几率降低 40%',
            domain: 'explicit',
            hash: 'stat.explicit.stat_less_block',
            mods: [{ name: '生锈之', tier: 'S1', level: 1, magnitudes: [{ min: '40', max: '40' }] }]
          }
        ]
      }
    }, { serverMode: 'cn', language: 'cn' })

    const $map = load(await renderToString(createSSRApp(ListingItemPreviewCard, {
      preview: mapPreview,
      language: 'cn'
    })))
    const mapMetas = $map('.lpc-mod-meta').map((_, el) => $map(el).text().trim()).get()
    assert.deepEqual(mapMetas, [
      '基底属性',
      '前缀属性 "坚定不移的" (等阶: 1)',
      '前缀属性 "燃烧的" (等阶: 1)',
      '后缀属性 "生锈之" (等阶: 1)'
    ])
    const explicitRows = $map('.lpc-mods-section').eq(1).find('.lpc-mod-row')
    assert.equal(explicitRows.length, 3, '3 条独立词缀（含 2 条双行复合词缀）应渲染为 3 个词缀块')
    assert.deepEqual(
      explicitRows.eq(0).find('.lpc-mod-text').map((_, el) => $map(el).text().trim()).get(),
      ['怪物生命总增 26(25-30)%', '怪物免疫晕眩']
    )
    assert.deepEqual(
      explicitRows.eq(2).find('.lpc-mod-text').map((_, el) => $map(el).text().trim()).get(),
      ['玩家的护甲总降 30%', '玩家的格挡几率降低 40%']
    )

    // 兼容未携带 compoundKey 的旧结构预览数据：连续同词缀名+同阶数仍只渲染一次词缀头
    const $legacyCard = load(await renderToString(createSSRApp(ListingItemPreviewCard, {
      language: 'cn',
      preview: {
        rarity: 'rare',
        name: '凶险的轴承',
        typeLine: '地图 (16阶)',
        modGroups: [
          {
            type: 'explicit',
            mods: [
              { text: '怪物生命总增 26%', affixNames: ['坚定不移的'], tier: 'P1', affixType: 'prefix', metaHeader: '前缀属性 "坚定不移的" (等阶: 1)' },
              { text: '怪物免疫晕眩', affixNames: ['坚定不移的'], tier: 'P1', affixType: 'prefix', metaHeader: '前缀属性 "坚定不移的" (等阶: 1)' }
            ]
          }
        ]
      }
    })))
    assert.deepEqual(
      $legacyCard('.lpc-mod-meta').map((_, el) => $legacyCard(el).text().trim()).get(),
      ['前缀属性 "坚定不移的" (等阶: 1)']
    )
    assert.equal($legacyCard('.lpc-mod-text').length, 2)
  } finally {
    await server.close()
  }
})
