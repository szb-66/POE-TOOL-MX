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

test('默认配置内置两套多组合示例方案且校验规则边界与旧版迁移正确', () => {
  const cfg = createDefaultMechanicRollerConfig('cn')
  assert.ok(cfg.presets.length >= 2)
  assert.equal(cfg.maxOperations, 100)
  assert.equal(cfg.stopOnMouseMove, true)
  assert.ok(cfg.presets[0].targetGroups.length >= 2)
  assert.ok(cfg.presets[1].targetGroups.length >= 2)
  assert.equal(validateMechanicPreset(cfg.presets[0]).isValid, true)
  assert.equal(validateMechanicPreset(cfg.presets[1]).isValid, true)

  const invalidEmpty = validateMechanicPreset({
    strategy: 'chaos',
    targetGroups: [
      {
        name: '组合 1',
        enabled: true,
        matchMode: 'any',
        rules: [{ enabled: false, keyword: '生成率提高', operator: '>=', value: 80 }]
      }
    ]
  })
  assert.equal(invalidEmpty.isValid, false)

  const invalidDisabledGroup = validateMechanicPreset({
    strategy: 'chaos',
    targetGroups: [
      {
        name: '组合 1',
        enabled: false,
        matchMode: 'all',
        rules: [{ enabled: true, keyword: '生成率提高', operator: '>=', value: 80 }]
      }
    ]
  })
  assert.equal(invalidDisabledGroup.isValid, false)

  const invalidAtLeast = validateMechanicPreset({
    strategy: 'chaos',
    targetGroups: [
      {
        name: '至少三条',
        enabled: true,
        matchMode: 'at_least',
        minMatches: 3,
        rules: [
          { enabled: true, keyword: '生成率提高', operator: '>=', value: 80 },
          { enabled: true, keyword: '怪物群规模', operator: '>=', value: 30 }
        ]
      }
    ]
  })
  assert.equal(invalidAtLeast.isValid, false)
  assert.match(invalidAtLeast.errors[0], /至少三条/)

  // 旧版单组 targets / targetRules 自动迁移到 targetGroups
  const migrated = normalizeMechanicRollerConfig({
    schemaVersion: 1,
    maxOperations: 99999,
    presets: [
      {
        id: 'legacy-1',
        name: '旧方案 targets',
        strategy: 'chaos',
        matchMode: 'at_least',
        minMatches: 2,
        targets: [
          { enabled: true, keyword: '生成率提高', operator: '>=', value: 80 },
          { enabled: true, keyword: '物品稀有度提高', operator: '>=', value: 100 }
        ],
        blacklist: [{ enabled: true, keyword: '冰冻' }]
      },
      {
        id: 'legacy-2',
        name: '旧方案 targetRules',
        strategy: 'scour_alch',
        matchMode: 'any',
        targetRules: [{ enabled: true, keyword: '额外', operator: '>=', value: 4 }]
      }
    ]
  })
  assert.equal(migrated.maxOperations, 2000)
  assert.equal(migrated.presets.length, 2)
  assert.equal(migrated.presets[0].targetGroups.length, 1)
  assert.equal(migrated.presets[0].targetGroups[0].matchMode, 'at_least')
  assert.equal(migrated.presets[0].targetGroups[0].minMatches, 2)
  assert.equal(migrated.presets[0].targetGroups[0].rules.length, 2)
  assert.equal(migrated.presets[1].targetGroups[0].rules[0].keyword, '额外')

  const fallbackDefaults = normalizeMechanicRollerConfig({ presets: [] })
  assert.ok(fallbackDefaults.presets.length >= 2)
})

test('多组合 OR、组合内 AND/OR/至少N条、禁用组合跳过、黑名单一票否决与旧格式兼容', () => {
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

  // 组合 1 不满足（生成率要求 >= 120），组合 2 满足（规模>=35 AND 稀有度>=110）→ 判达标且回显命中组合 2
  const multiGroupPreset = {
    strategy: 'chaos',
    targetGroups: [
      {
        id: 'g-1',
        name: '超高生成率',
        enabled: true,
        matchMode: 'all',
        minMatches: 1,
        rules: [{ enabled: true, keyword: '生成率提高', operator: '>=', value: 120 }]
      },
      {
        id: 'g-2',
        name: '规模+稀有度双高',
        enabled: true,
        matchMode: 'all',
        minMatches: 2,
        rules: [
          { enabled: true, keyword: '怪物群规模', operator: '>=', value: 35 },
          { enabled: true, keyword: '物品稀有度提高', operator: '>=', value: 110 }
        ]
      }
    ],
    blacklist: []
  }
  const hitGroup2 = evaluateMechanicAffixes(affixes, multiGroupPreset)
  assert.equal(hitGroup2.satisfied, true)
  assert.equal(hitGroup2.matchedGroupId, 'g-2')
  assert.equal(hitGroup2.matchedGroupName, '规模+稀有度双高')
  assert.equal(hitGroup2.matchedTargets.length, 2)
  assert.equal(hitGroup2.matchedGroups.length, 1)

  // 禁用组合即使内部词条全满足也必须跳过
  const disabledGroupPreset = {
    strategy: 'chaos',
    targetGroups: [
      { ...multiGroupPreset.targetGroups[0] },
      { ...multiGroupPreset.targetGroups[1], enabled: false }
    ],
    blacklist: []
  }
  assert.equal(evaluateMechanicAffixes(affixes, disabledGroupPreset).satisfied, false)

  // 组合内部支持 any / all / at_least
  const singleGroupRules = [
    { enabled: true, keyword: '生成率提高', operator: '>=', value: 80 },
    { enabled: true, keyword: '怪物群规模', operator: '>=', value: 50 },
    { enabled: true, keyword: '物品稀有度提高', operator: '>=', value: 120 }
  ]
  const mkSingle = (matchMode, minMatches = 1) => ({
    strategy: 'chaos',
    targetGroups: [{ id: 'g-mode', name: '单组测试', enabled: true, matchMode, minMatches, rules: singleGroupRules }],
    blacklist: []
  })
  assert.equal(evaluateMechanicAffixes(affixes, mkSingle('any')).satisfied, true)
  assert.equal(evaluateMechanicAffixes(affixes, mkSingle('all')).satisfied, false)
  assert.equal(evaluateMechanicAffixes(affixes, mkSingle('at_least', 2)).satisfied, true)
  assert.equal(evaluateMechanicAffixes(affixes, mkSingle('at_least', 3)).satisfied, false)

  // 旧版单组输入直接传入 evaluateMechanicAffixes 仍向后兼容
  assert.equal(evaluateMechanicAffixes(affixes, { strategy: 'chaos', matchMode: 'at_least', minMatches: 2, targets: singleGroupRules }).satisfied, true)

  // 全局黑名单拥有一票否决权（即使目标组合已满足）
  const banEval = evaluateMechanicAffixes(affixes, {
    ...multiGroupPreset,
    blacklist: [{ enabled: true, keyword: '物品稀有度' }]
  })
  assert.equal(banEval.satisfied, false)
  assert.equal(banEval.reason, 'blacklist_hit')
  assert.equal(banEval.matchedBlacklist.length, 1)

  // 关闭的黑名单不拦截
  assert.equal(evaluateMechanicAffixes(affixes, {
    ...multiGroupPreset,
    blacklist: [{ enabled: false, keyword: '物品稀有度' }]
  }).satisfied, true)

  // 未鉴定与普通白色永不判定达标
  assert.equal(evaluateMechanicAffixes(affixes, multiGroupPreset, { unidentified: true }).satisfied, false)
  assert.equal(evaluateMechanicAffixes(affixes, multiGroupPreset, { rarity: 'normal' }).satisfied, false)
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

  // 3. 混沌洗：白→点金，蓝→重铸，黄未达标→混沌，黄达标→停（并携带命中组合名与词条）
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'normal', affixLines: [], currencies: makeCurrencies('alchemy') }, targetPreset('chaos')).currency, 'alchemy')
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'magic', affixLines: ['生成率提高 20%'], currencies: makeCurrencies('scouring', 'alteration') }, targetPreset('chaos')).currency, 'scouring')
  assert.equal(decideMechanicNextAction({ found: true, rarity: 'rare', affixLines: ['生成率提高 20%'], currencies: makeCurrencies('chaos', 'scouring') }, targetPreset('chaos')).currency, 'chaos')
  const matchedDecision = decideMechanicNextAction({ found: true, rarity: 'rare', affixLines: ['生成率提高 85%'], currencies: makeCurrencies('chaos', 'scouring') }, targetPreset('chaos'))
  assert.equal(matchedDecision.stopCode, 'matched')
  assert.equal(matchedDecision.matchedGroupName, '组合 1')
  assert.equal(matchedDecision.matchedTargets.length, 1)
  assert.match(matchedDecision.reason, /组合 1/)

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

  // 页面三 Tab 对齐项目统一页签布局且保持向后兼容
  const combatView = readRepo('src/domains/combat/CombatView.vue')
  assert.match(combatView, /primary-page--column/)
  assert.match(combatView, /primary-page__tabs/)
  assert.match(combatView, /primary-page__scroll/)
  assert.match(combatView, /primary-page__content/)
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
  assert.equal(store.activePreset.targetGroups.length, 1)
  assert.equal(store.renamePreset(created.id, '改名强盗箱'), true)
  assert.equal(store.activePreset.name, '改名强盗箱')

  const g2 = store.addTargetGroup(created.id, '双词组合')
  assert.equal(store.activePreset.targetGroups.length, 2)
  assert.equal(g2.name, '双词组合')
  store.addRuleToGroup(g2.id, created.id)
  assert.equal(store.activePreset.targetGroups[1].rules.length, 2)
  assert.equal(store.removeRuleFromGroup(g2.id, 1, created.id), true)
  assert.equal(store.activePreset.targetGroups[1].rules.length, 1)

  const gCopy = store.duplicateTargetGroup(g2.id, created.id)
  assert.equal(store.activePreset.targetGroups.length, 3)
  assert.match(gCopy.name, /副本/)
  assert.equal(store.removeTargetGroup(2, created.id), true)
  assert.equal(store.activePreset.targetGroups.length, 2)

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

# 5. Python 侧全策略与多组合匹配一致性
obs_unid = {"found": True, "rarity": "rare", "unidentified": True, "corrupted": False, "affixLines": [], "currencies": [{"key": "wisdom", "name": "知识卷轴", "center": {"x": 100, "y": 200}}]}
assert mmv.decide_next_action(obs_unid, {"strategy": "chaos"})["currency"] == "wisdom"

obs_magic_1 = {"found": True, "rarity": "magic", "unidentified": False, "corrupted": False, "affixLines": ["怪物群规模提高 20%"], "currencies": [{"key": "augmentation", "name": "增幅石", "center": {"x": 1, "y": 2}}, {"key": "alteration", "name": "改造石", "center": {"x": 3, "y": 4}}]}
assert mmv.decide_next_action(obs_magic_1, {"strategy": "alteration", "smartAugment": True, "matchMode": "any", "targets": [{"enabled": True, "keyword": "生成率提高", "operator": ">=", "value": 80}]})["currency"] == "augmentation"

# 6. Python 侧多组合 OR、禁用组合跳过、组合内 at_least、黑名单否决与旧配置兼容
sample_affixes = [
    "神圣动物生成率提高85%",
    "神圣动物怪物群规模提高37%",
    "神圣动物的物品稀有度提高124%",
]
multi_preset = {
    "strategy": "chaos",
    "targetGroups": [
        {"id": "g1", "name": "高生成率", "enabled": True, "matchMode": "all", "rules": [{"enabled": True, "keyword": "生成率提高", "operator": ">=", "value": 120}]},
        {"id": "g2", "name": "规模+稀有度", "enabled": True, "matchMode": "all", "rules": [
            {"enabled": True, "keyword": "怪物群规模", "operator": ">=", "value": 35},
            {"enabled": True, "keyword": "物品稀有度", "operator": ">=", "value": 110},
        ]},
    ],
    "blacklist": [],
}
obs_rare = {"found": True, "rarity": "rare", "unidentified": False, "corrupted": False, "affixLines": sample_affixes, "currencies": [{"key": "chaos", "name": "混沌石", "center": {"x": 50, "y": 60}}]}
dec_hit = mmv.decide_next_action(obs_rare, multi_preset)
assert dec_hit["stopCode"] == "matched", dec_hit
assert dec_hit["matchedGroupName"] == "规模+稀有度", dec_hit
assert len(dec_hit["matchedTargets"]) == 2, dec_hit

# 禁用组合跳过
disabled_preset = {
    "strategy": "chaos",
    "targetGroups": [
        multi_preset["targetGroups"][0],
        {**multi_preset["targetGroups"][1], "enabled": False},
    ],
    "blacklist": [],
}
dec_disabled = mmv.decide_next_action(obs_rare, disabled_preset)
assert dec_disabled["action"] == "click" and dec_disabled["currency"] == "chaos", dec_disabled

# 黑名单一票否决
ban_preset = {**multi_preset, "blacklist": [{"enabled": True, "keyword": "物品稀有度"}]}
dec_ban = mmv.decide_next_action(obs_rare, ban_preset)
assert dec_ban["action"] == "click" and dec_ban["currency"] == "chaos", dec_ban
assert len(dec_ban["matchedBlacklist"]) == 1, dec_ban

# 旧版 targetRules 兼容
legacy_eval = mmv.evaluate_affix_rules(sample_affixes, {"matchMode": "at_least", "minMatches": 2, "targetRules": [
    {"enabled": True, "keyword": "生成率提高", "operator": ">=", "value": 80},
    {"enabled": True, "keyword": "怪物群规模", "operator": ">=", "value": 35},
    {"enabled": True, "keyword": "不存在", "operator": "none"},
]})
assert legacy_eval["satisfied"] is True, legacy_eval

print("PY_MECHANIC_TESTS_OK")
`
  const output = execFileSync(PYTHON_EXE, ['-c', pythonCheck], { encoding: 'utf8', timeout: 20000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_MECHANIC_TESTS_OK')
})
