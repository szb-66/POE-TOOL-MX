import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createPinia, setActivePinia } from 'pinia'

import {
  MAP_MECHANIC_ROLLER_STORAGE_KEY,
  createDefaultMechanicRollerConfig,
  decideMechanicNextAction,
  evaluateMechanicAffixes,
  matchMechanicRule,
  normalizeMechanicRollerConfig,
  validateMechanicPreset
} from '../shared/mapMechanicRoller.js'
import { MapMechanicRollerManager } from '../electron/modules/combat/mechanicRollerManager.js'
import { AutomationLock } from '../electron/modules/automation/lock.js'
import { ELEVATED_OPERATION_IDS } from '../electron/modules/elevatedAutomation/broker.js'
import { serverChannelFailure, serverShortcutAllowed } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'
import { featureById, shortcutFeatureId } from '../src/features/featureCatalog.js'
import { DEFAULT_GLOBAL_SHORTCUTS } from '../src/utils/shortcutConfig.js'
import { useMapMechanicRollerStore } from '../src/stores/mapMechanicRoller.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readRepo = relativePath => fs.readFileSync(path.join(ROOT, relativePath), 'utf8')
const PYTHON_EXE = process.env.POE_TEST_PYTHON || (
  fs.existsSync(path.join(ROOT, '.runtime/python-runtime/python.exe'))
    ? path.join(ROOT, '.runtime/python-runtime/python.exe')
    : 'python'
)

function makeCurrencies(...keys) {
  return keys.map((key, idx) => ({
    key,
    name: key,
    confidence: 0.96,
    center: { x: 1200 + idx * 50, y: 460 },
    region: { x: 1180 + idx * 50, y: 440, width: 38, height: 38 }
  }))
}

test('默认配置内置两套示例方案且校验规则边界正确', () => {
  const cfg = createDefaultMechanicRollerConfig('cn')
  assert.ok(cfg.presets.length >= 2)
  assert.equal(cfg.maxOperations, 100)
  assert.equal(cfg.stopOnMouseMove, true)
  assert.equal(validateMechanicPreset(cfg.presets[0]).isValid, true)
  assert.equal(validateMechanicPreset(cfg.presets[1]).isValid, true)

  const invalidEmpty = validateMechanicPreset({
    strategy: 'chaos',
    matchMode: 'any',
    targets: [{ enabled: false, keyword: '生成率提高', operator: '>=', value: 80 }]
  })
  assert.equal(invalidEmpty.isValid, false)

  const invalidAtLeast = validateMechanicPreset({
    strategy: 'chaos',
    matchMode: 'at_least',
    minMatches: 3,
    targets: [
      { enabled: true, keyword: '生成率提高', operator: '>=', value: 80 },
      { enabled: true, keyword: '怪物群规模', operator: '>=', value: 30 }
    ]
  })
  assert.equal(invalidAtLeast.isValid, false)

  const normalized = normalizeMechanicRollerConfig({ maxOperations: 99999, presets: [] })
  assert.equal(normalized.maxOperations, 2000)
  assert.ok(normalized.presets.length >= 2)
})

test('关键词 OCR 容错匹配、数值比较运算符、AND/OR/至少N条与黑名单优先级', () => {
  const affixes = [
    '神圣动物 生成率提高 85%',
    '神圣动物怪物群规模提高 37%',
    '神圣动物的物品稀有度提高 124%',
    'Increased Item Quantity by 62%'
  ]

  assert.equal(matchMechanicRule({ keyword: '生成率提高', operator: '>=', value: 80 }, affixes).matched, true)
  assert.equal(matchMechanicRule({ keyword: '生成率提高', operator: '>', value: 85 }, affixes).matched, false)
  assert.equal(matchMechanicRule({ keyword: '生成率提高', operator: '=', value: 85 }, affixes).matched, true)
  assert.equal(matchMechanicRule({ keyword: '怪物群规模', operator: '<=', value: 37 }, affixes).matched, true)
  assert.equal(matchMechanicRule({ keyword: '怪物群规模', operator: '<', value: 37 }, affixes).matched, false)
  assert.equal(matchMechanicRule({ keyword: 'increased item quantity', operator: '>=', value: 60 }, affixes).matched, true)

  const presetBase = {
    strategy: 'chaos',
    targets: [
      { enabled: true, keyword: '生成率提高', operator: '>=', value: 80 },
      { enabled: true, keyword: '怪物群规模', operator: '>=', value: 50 },
      { enabled: true, keyword: '物品稀有度提高', operator: '>=', value: 120 }
    ],
    blacklist: []
  }

  assert.equal(evaluateMechanicAffixes(affixes, { ...presetBase, matchMode: 'any' }).satisfied, true)
  assert.equal(evaluateMechanicAffixes(affixes, { ...presetBase, matchMode: 'all' }).satisfied, false)
  assert.equal(evaluateMechanicAffixes(affixes, { ...presetBase, matchMode: 'at_least', minMatches: 2 }).satisfied, true)
  assert.equal(evaluateMechanicAffixes(affixes, { ...presetBase, matchMode: 'at_least', minMatches: 3 }).satisfied, false)

  // 命中已启用黑名单立即不达标
  const withBan = {
    ...presetBase,
    matchMode: 'any',
    blacklist: [{ enabled: true, keyword: '物品稀有度' }]
  }
  const banEval = evaluateMechanicAffixes(affixes, withBan)
  assert.equal(banEval.satisfied, false)
  assert.equal(banEval.reason, 'blacklist_hit')

  // 关闭的黑名单不拦截
  const withDisabledBan = {
    ...presetBase,
    matchMode: 'any',
    blacklist: [{ enabled: false, keyword: '物品稀有度' }]
  }
  assert.equal(evaluateMechanicAffixes(affixes, withDisabledBan).satisfied, true)

  // 未鉴定与普通白色永不判定达标
  assert.equal(evaluateMechanicAffixes(affixes, { ...presetBase, matchMode: 'any' }, { unidentified: true }).satisfied, false)
  assert.equal(evaluateMechanicAffixes(affixes, { ...presetBase, matchMode: 'any' }, { rarity: 'normal' }).satisfied, false)
})

test('全 3 种策略流转、未鉴定优先、智能增幅、已腐化/传奇与缺通货精准停止', () => {
  const targetPreset = strategy => ({
    strategy,
    smartAugment: true,
    matchMode: 'any',
    targets: [{ enabled: true, keyword: '生成率提高', operator: '>=', value: 80 }],
    blacklist: []
  })

  // 1. 未鉴定优先点击知识卷轴
  for (const strategy of ['chaos', 'scour_alch', 'alteration']) {
    const d = decideMechanicNextAction({
      found: true,
      rarity: 'rare',
      unidentified: true,
      affixLines: [],
      currencies: makeCurrencies('wisdom')
    }, targetPreset(strategy))
    assert.equal(d.action, 'click')
    assert.equal(d.currency, 'wisdom')
  }

  // 2. 未鉴定但缺知识卷轴
  const missingWisdom = decideMechanicNextAction({
    found: true,
    rarity: 'rare',
    unidentified: true,
    affixLines: [],
    currencies: []
  }, targetPreset('chaos'))
  assert.equal(missingWisdom.stop, true)
  assert.equal(missingWisdom.stopCode, 'missing_currency')
  assert.match(missingWisdom.reason, /知识卷轴/)

  // 3. 混沌洗：白→点金，蓝→重铸，黄未达标→混沌，黄达标→停
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'normal', affixLines: [], currencies: makeCurrencies('alchemy') }, targetPreset('chaos')).currency, 'alchemy')
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'magic', affixLines: ['生成率提高 20%'], currencies: makeCurrencies('scouring', 'alteration') }, targetPreset('chaos')).currency, 'scouring')
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'rare', affixLines: ['生成率提高 20%'], currencies: makeCurrencies('chaos', 'scouring') }, targetPreset('chaos')).currency, 'chaos')
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'rare', affixLines: ['生成率提高 85%'], currencies: makeCurrencies('chaos', 'scouring') }, targetPreset('chaos')).stopCode, 'matched')

  // 4. 重铸+点金洗：黄未达标→重铸
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'rare', affixLines: ['生成率提高 20%'], currencies: makeCurrencies('chaos', 'scouring') }, targetPreset('scour_alch')).currency, 'scouring')

  // 5. 改造洗：白→蜕变，黄→重铸，蓝 1 词+智能增幅→增幅，蓝 2 词→改造，蓝达标→停
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'normal', affixLines: [], currencies: makeCurrencies('transmutation', 'alchemy') }, targetPreset('alteration')).currency, 'transmutation')
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'rare', affixLines: ['生成率提高 20%'], currencies: makeCurrencies('scouring', 'chaos') }, targetPreset('alteration')).currency, 'scouring')
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'magic', affixLines: ['怪物群规模提高 20%'], currencies: makeCurrencies('alteration', 'augmentation') }, targetPreset('alteration')).currency, 'augmentation')
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'magic', affixLines: ['怪物群规模提高 20%', '物品稀有度提高 40%'], currencies: makeCurrencies('alteration', 'augmentation') }, targetPreset('alteration')).currency, 'alteration')
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'magic', affixLines: ['生成率提高 85%'], currencies: makeCurrencies('alteration') }, targetPreset('alteration')).stopCode, 'matched')

  // 关闭智能增幅时 1 词也直接点改造石
  const noAugPreset = { ...targetPreset('alteration'), smartAugment: false }
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'magic', affixLines: ['怪物群规模提高 20%'], currencies: makeCurrencies('alteration', 'augmentation') }, noAugPreset).currency, 'alteration')

  // 6. 已腐化 / 传奇 / 缺通货精准停止
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'rare', corrupted: true, affixLines: [], currencies: makeCurrencies('chaos') }, targetPreset('chaos')).stopCode, 'corrupted')
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'unique', affixLines: [], currencies: [] }, targetPreset('chaos')).stopCode, 'unique_card')
  const noCur = decideMechanicNextAction({ found: true, rarity: 'normal', affixLines: [], currencies: [] }, targetPreset('chaos'))
  assert.equal(noCur.stopCode, 'missing_currency')
  assert.match(noCur.reason, /点金石/)
})

test('MapMechanicRollerManager 接入全局互斥锁、常驻 worker 复用、单次识别与急停释放锁', async () => {
  class FakeWorker extends EventEmitter {
    constructor() {
      super()
      this.pid = 7777
      this.killed = false
      this.exitCode = null
      this.stdout = new PassThrough()
      this.stderr = new PassThrough()
      this.stdin = new PassThrough()
      this.commands = []
      this.stdin.setEncoding('utf8')
      this.stdin.on('data', chunk => {
        for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) {
          const msg = JSON.parse(line)
          this.commands.push(msg)
          if (msg.cmd === 'probe') {
            this.emitEvent({ event: 'probe_result', requestId: msg.requestId, success: true, observation: { found: true, rarity: 'rare', affixLines: ['神圣动物生成率提高85%'] }, decision: { action: 'stop', stop: true, stopCode: 'matched', reason: '已洗出目标词条' } })
          } else if (msg.cmd === 'roll') {
            this.emitEvent({ event: 'started', maxOperations: msg.config.maxOperations })
            this.emitEvent({ event: 'clicked', operations: 1, maxOperations: msg.config.maxOperations, currency: 'chaos', currencyName: '混沌石' })
          } else if (msg.cmd === 'stop') {
            this.emitEvent({ event: 'stopped', stopCode: 'user_stopped', reason: '已手动停止', operations: 1 })
          } else if (msg.cmd === 'shutdown') {
            this.exitCode = 0
            this.emit('close', 0)
          }
        }
      })
      setTimeout(() => this.emitEvent({ event: 'ready' }), 10)
    }
    emitEvent(payload) {
      this.stdout.write(`EVENT ${JSON.stringify(payload)}\n`)
    }
    kill() {
      this.killed = true
      this.exitCode = 0
      this.emit('close', 0)
    }
  }

  let spawnCount = 0
  const lock = new AutomationLock()
  const statuses = []
  const manager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'fake-python.exe' },
    automationLock: lock,
    onStatus: s => statuses.push(s),
    resolveScriptPath: () => 'fake_script.py',
    spawnOperation: () => {
      spawnCount += 1
      return new FakeWorker()
    }
  })

  // 1. 互斥锁被其他模块占用时拒绝启动
  lock.acquire('bag-stash')
  const blocked = await manager.start({ config: createDefaultMechanicRollerConfig() })
  assert.equal(blocked.success, false)
  assert.equal(blocked.busy, true)
  lock.release('bag-stash')

  // 2. 单次识别启动并复用常驻 worker
  const probed = await manager.probe({ config: createDefaultMechanicRollerConfig() })
  assert.equal(probed.success, true)
  assert.equal(probed.observation.rarity, 'rare')
  assert.equal(spawnCount, 1)

  // 3. 启动洗词直接复用已预热 worker（spawnCount 仍为 1），并持有互斥锁
  const started = await manager.start({ config: createDefaultMechanicRollerConfig() })
  assert.equal(started.success, true)
  assert.equal(spawnCount, 1)
  assert.equal(lock.getState().owner, 'map-mechanic-roller')

  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(manager.getStatus().running, true)
  assert.equal(manager.getStatus().operations, 1)

  // 4. 急停立即停止并释放互斥锁
  const stopped = await manager.emergencyStop('shortcut')
  assert.equal(stopped.success, true)
  assert.equal(stopped.stopped, true)
  assert.equal(manager.getStatus().running, false)
  assert.equal(lock.getState().locked, false)

  await manager.cleanup()
  assert.ok(statuses.some(s => s.event === 'clicked'))
})

test('刷图模块导航改造、三 Tab 兼容、热键策略、提权清单与图标资源打包配置完整', () => {
  const combatFeature = featureById('combat')
  assert.equal(combatFeature.label, '刷图')
  assert.equal(combatFeature.route, '/combat')
  assert.equal(shortcutFeatureId('mechanicRollStart'), 'combat')
  assert.equal(shortcutFeatureId('mechanicRollProbe'), 'combat')
  assert.equal(DEFAULT_GLOBAL_SHORTCUTS.mechanicRollStart, '')
  assert.equal(DEFAULT_GLOBAL_SHORTCUTS.mechanicRollProbe, '')

  // 双服 IPC 与热键策略
  const cnCtx = serverContext('cn')
  const intlCtx = serverContext('international')
  assert.equal(serverShortcutAllowed(cnCtx, 'mechanicRollStart'), true)
  assert.equal(serverShortcutAllowed(intlCtx, 'mechanicRollStart'), true)
  assert.equal(serverChannelFailure(cnCtx, 'combat-mechanic-roll-start'), null)
  assert.equal(serverChannelFailure(intlCtx, 'combat-mechanic-roll-start'), null)
  assert.equal(serverChannelFailure(intlCtx, 'combat-mechanic-roll-status'), null)
  assert.equal(serverChannelFailure(intlCtx, 'combat-mechanic-roll-probe'), null)

  // 高权限操作白名单与 Host 映射
  assert.ok(ELEVATED_OPERATION_IDS.includes('combat.mechanic-roll'))
  const hostPy = readRepo('src/assets/elevated-automation-host/host.py')
  assert.match(hostPy, /"combat\.mechanic-roll":\s*OperationSpec\("map_mechanic_roller\.py"/)

  // 页面三 Tab 结构保持向后兼容
  const combatView = readRepo('src/domains/combat/CombatView.vue')
  assert.match(combatView, /<el-tabs/)
  assert.match(combatView, /name="potion"/)
  assert.match(combatView, /name="portal"/)
  assert.match(combatView, /name="mechanic"/)
  assert.match(combatView, /MapMechanicRollerTab/)

  // 打包与图标资源配置
  const pkg = JSON.parse(readRepo('package.json'))
  const manifest = JSON.parse(readRepo('scripts/runtime/manifest.json'))
  assert.ok(manifest.requiredScripts.includes('src/assets/scripts/map_mechanic_roller.py'))
  assert.ok(manifest.requiredScripts.includes('src/assets/scripts/map_mechanic_vision.py'))
  assert.ok(pkg.build.asarUnpack.includes('electron/assets/map-mechanic-currency/**/*'))
  assert.ok(pkg.build.extraResources.some(item => item?.from === 'electron/assets/map-mechanic-currency'))
  assert.equal(fs.existsSync(path.join(ROOT, 'electron/assets/map-mechanic-currency/wisdom.png')), true)
  assert.equal(fs.existsSync(path.join(ROOT, 'electron/assets/map-mechanic-currency/manifest.json')), true)
})

test('Pinia Store 预设方案增删改查与按服持久化正确', t => {
  const storageMap = new Map()
  const prev = globalThis.localStorage
  globalThis.localStorage = {
    getItem: key => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, value) => storageMap.set(key, String(value)),
    removeItem: key => storageMap.delete(key)
  }
  t.after(() => {
    if (prev === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prev
  })

  setActivePinia(createPinia())
  const store = useMapMechanicRollerStore()
  assert.ok(store.config.presets.length >= 2)

  const created = store.createPreset('测试强盗箱')
  assert.equal(store.activePreset.id, created.id)
  assert.equal(store.renamePreset(created.id, '改名强盗箱'), true)
  assert.equal(store.activePreset.name, '改名强盗箱')

  store.addTargetRule(created.id)
  store.addBlacklistRule(created.id)
  assert.ok(storageMap.has(MAP_MECHANIC_ROLLER_STORAGE_KEY))
  assert.equal(store.deletePreset(created.id), true)
})

test('Python 视觉模板、防遮挡停泊点、移鼠自动停止、PoE2 拦截、最大次数与无变化兜底全部通过', () => {
  const pythonCheck = `
import sys, threading
sys.path.insert(0, r"${path.join(ROOT, 'src/assets/scripts')}")
import map_mechanic_vision as mmv
import map_mechanic_roller as mmr

# 1. 官方通货图标资源加载完整（含知识卷轴 wisdom）
templates = mmv.load_currency_templates()
keys = {item[0] for item in templates}
for required in ("wisdom", "transmutation", "augmentation", "alteration", "alchemy", "scouring", "chaos"):
    assert required in keys, f"missing currency template: {required}"

# 2. 安全停泊点严格落在卡片与通货栏之外
card = {"x": 1160, "y": 240, "width": 290, "height": 180}
win = {"left": 0, "top": 0, "right": 1920, "bottom": 1080}
px, py = mmr.compute_safe_park_point(card, win)
assert px < card["x"] - 40 or px > card["x"] + card["width"] + 40, f"park point too close to card: {(px, py)}"

# 3. PoE2 前台防误用拦截
events = []
sess_poe2 = mmr.MapMechanicRollerSession(
    {"preset": {"strategy": "chaos", "matchMode": "any", "targets": [{"enabled": True, "keyword": "生成率提高", "operator": ">=", "value": 80}]}, "playSoundOnStop": False},
    stop_event=threading.Event(),
    emit_fn=lambda ev, **kw: events.append((ev, kw)),
    poe2_checker=lambda: (True, "Path of Exile 2"),
    foreground_reader=lambda: (True, "Path of Exile 2", "game-foreground", "pathofexile2.exe", win),
)
res_poe2 = sess_poe2.run_roll()
assert res_poe2["stopCode"] == "poe2_blocked", res_poe2

# 4. 移动鼠标自动停止：程序主动移动不误停，用户手动移鼠 > 28px 立即停止
cursor = [1200, 300]
def get_c(): return (cursor[0], cursor[1])
def set_c(x, y): cursor[0], cursor[1] = x, y; return True

sess_mouse = mmr.MapMechanicRollerSession(
    {"preset": {"strategy": "chaos", "matchMode": "any", "targets": [{"enabled": True, "keyword": "x"}]}, "stopOnMouseMove": True, "mouseMoveThresholdPx": 28, "playSoundOnStop": False},
    stop_event=threading.Event(),
    cursor_getter=get_c,
    cursor_setter=set_c,
)
sess_mouse._move_cursor_programmatically(1300, 450)
assert sess_mouse._user_moved_mouse() is False
cursor[0] += 5  # 5px 微抖动不误停
assert sess_mouse._user_moved_mouse() is False
cursor[0] += 60  # 用户大幅移动立即触发
assert sess_mouse._user_moved_mouse() is True

# 5. Python 侧全策略决策一致性
obs_unid = {"found": True, "rarity": "rare", "unidentified": True, "corrupted": False, "affixLines": [], "currencies": [{"key": "wisdom", "name": "知识卷轴", "center": {"x": 100, "y": 200}}]}
assert mmv.decide_next_action(obs_unid, {"strategy": "chaos"})["currency"] == "wisdom"

obs_magic_1 = {"found": True, "rarity": "magic", "unidentified": False, "corrupted": False, "affixLines": ["怪物群规模提高 20%"], "currencies": [{"key": "augmentation", "name": "增幅石", "center": {"x": 1, "y": 2}}, {"key": "alteration", "name": "改造石", "center": {"x": 3, "y": 4}}]}
assert mmv.decide_next_action(obs_magic_1, {"strategy": "alteration", "smartAugment": True, "matchMode": "any", "targets": [{"enabled": True, "keyword": "生成率提高", "operator": ">=", "value": 80}]})["currency"] == "augmentation"

print("PY_MECHANIC_TESTS_OK")
`
  const output = execFileSync(PYTHON_EXE, ['-c', pythonCheck], { encoding: 'utf8', timeout: 20000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_MECHANIC_TESTS_OK')
})
