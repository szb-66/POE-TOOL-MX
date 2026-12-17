import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createPinia, setActivePinia } from 'pinia'

import {
  MAP_MECHANIC_ROLLER_STORAGE_KEY,
  createDefaultMechanicRollerConfig,
  createDefaultMechanicRollerPresets,
  decideMechanicNextAction,
  detectMechanicCardLanguage,
  detectMechanicTextLanguage,
  evaluateMechanicAffixes,
  extractNumericValues,
  matchMechanicRule,
  normalizeChineseQuantifierNumbers,
  normalizeMechanicRollerConfig,
  resolveCatalogEntriesForMechanicKeyword,
  resolveMechanicEquivalentKeywords,
  toSimplifiedMechanicText,
  validateMechanicPreset
} from '../shared/mapMechanicRoller.js'
import {
  GAME_LANGUAGES,
  resolveEffectiveGameLanguage
} from '../shared/gameLanguage.js'
import {
  applyLocalizationStatusSnapshot,
  effectiveGameLanguage,
  setGameLanguageContext
} from '../src/utils/gameLanguageState.js'
import {
  MapMechanicRollerManager,
  evaluateMechanicWatchAreaGate
} from '../electron/modules/combat/mechanicRollerManager.js'
import {
  MECHANIC_FEEDBACK_CHANNEL,
  MechanicFeedbackOverlayManager,
  buildMechanicFeedbackBanner,
  computeMechanicOverlayLayout,
  convertMatchedScreenRegionsToDip,
  mechanicFeedbackBounds
} from '../electron/modules/combat/mechanicFeedbackOverlay.js'
import {
  MECHANIC_CARD_BUTTON_GAP_DIP,
  MECHANIC_CARD_BUTTON_SIZE,
  MECHANIC_CARD_CLICK_GUARD_MS,
  MECHANIC_CARD_MOVE_DEADZONE_DIP,
  MECHANIC_CARD_OVERLAY_STATE_CHANNEL,
  MechanicCardOverlayManager,
  computeCardButtonDipBounds,
  shouldUpdateOverlayBounds
} from '../electron/modules/combat/mechanicCardOverlay.js'
import {
  createMapMechanicRollerController,
  notifyMechanicRollerStopped,
  resolveMechanicStopToast
} from '../src/utils/mapMechanicRollerController.js'
import { WINDOW_TITLES } from '../electron/modules/window/createAppWindow.js'
import { AutomationLock } from '../electron/modules/automation/lock.js'
import { ELEVATED_OPERATION_IDS } from '../electron/modules/elevatedAutomation/broker.js'
import { serverChannelFailure, serverShortcutAllowed } from '../electron/modules/app/serverIpcPolicy.js'
import { serverContext } from '../shared/serverMode.js'
import { featureById, shortcutFeatureId } from '../src/features/featureCatalog.js'
import { DEFAULT_GLOBAL_SHORTCUTS } from '../src/utils/shortcutConfig.js'
import { useMapMechanicRollerStore } from '../src/stores/mapMechanicRoller.js'
import {
  MAP_MECHANIC_AFFIX_CATALOG_META,
  MAP_MECHANIC_AFFIX_SUGGESTIONS
} from '../src/data/mapMechanicAffixSuggestionsData.js'
import {
  appendOcrLineToBlacklist,
  appendOcrLineToTargetGroup,
  applyTargetSuggestionToRule,
  detectMechanicInputLanguage,
  extractMechanicRuleFromOcrLine,
  inferPresetMechanicCategory,
  resolveMechanicSuggestionLanguage,
  searchMechanicAffixSuggestions
} from '../src/utils/mapMechanicAffixSuggestions.js'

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
  assert.ok(pkg.build.asarUnpack.includes('shared/mapMechanicAffixCatalog.json'))
  assert.ok(pkg.build.extraResources.some(item => item?.from === 'shared/mapMechanicAffixCatalog.json'))
  assert.equal(fs.existsSync(path.join(ROOT, 'shared/mapMechanicAffixCatalog.json')), true)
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

test('离线双语玩法词库完整性、无数值/百分号残留与官方预设 OCR 严格对齐', () => {
  assert.equal(MAP_MECHANIC_AFFIX_CATALOG_META.gameVersion, '3.30.0')
  assert.ok(MAP_MECHANIC_AFFIX_SUGGESTIONS.length >= 50)

  const strongboxEntries = MAP_MECHANIC_AFFIX_SUGGESTIONS.filter(item => item.category === 'strongbox')
  const harvestEntries = MAP_MECHANIC_AFFIX_SUGGESTIONS.filter(item => item.category === 'harvest_roots')
  assert.ok(strongboxEntries.length >= 30, `保险箱词条数量不足：${strongboxEntries.length}`)
  assert.ok(harvestEntries.length >= 20, `花园根须词条数量不足：${harvestEntries.length}`)

  const seenIds = new Set()
  for (const item of MAP_MECHANIC_AFFIX_SUGGESTIONS) {
    assert.ok(item.id && !seenIds.has(item.id), `重复或空 ID：${item.id}`)
    seenIds.add(item.id)
    assert.ok(['strongbox', 'harvest_roots'].includes(item.category), `非法分类：${item.category}`)
    assert.ok(['prefix', 'suffix'].includes(item.affixType), `非法前后缀：${item.affixType}`)
    assert.ok(item.keywordCn.trim().length > 0, `空中文关键词：${item.id}`)
    assert.ok(item.keywordEn.trim().length > 0, `空英文关键词：${item.id}`)
    assert.ok(item.exampleCn.trim().length > 0, `空中文示例：${item.id}`)
    assert.ok(item.exampleEn.trim().length > 0, `空英文示例：${item.id}`)

    // 匹配关键词严禁残留数字或百分号
    assert.equal(/[%\uff05\d]/.test(item.keywordCn), false, `中文关键词含数字或%：${item.id} -> ${item.keywordCn}`)
    assert.equal(/[%\uff05\d]/.test(item.keywordEn), false, `英文关键词含数字或%：${item.id} -> ${item.keywordEn}`)

    // 匹配关键词必须能被真实 OCR 匹配器直接命中对应示例
    assert.equal(
      matchMechanicRule({ keyword: item.keywordCn, operator: 'none' }, [item.exampleCn]).matched,
      true,
      `中文关键词未命中示例：${item.id} (${item.keywordCn} vs ${item.exampleCn})`
    )
    assert.equal(
      matchMechanicRule({ keyword: item.keywordEn, operator: 'none' }, [item.exampleEn]).matched,
      true,
      `英文关键词未命中示例：${item.id} (${item.keywordEn} vs ${item.exampleEn})`
    )
  }

  // 校对默认国服/国际服示例预设能精准命中官方实机词缀文本
  const cnDefaults = createDefaultMechanicRollerConfig('cn')
  const cnBoxPreset = cnDefaults.presets.find(p => p.id === 'preset-strongbox')
  const cnBoxBanHit = evaluateMechanicAffixes(['引爆附近的灵柩', '内含物品的数量提高 55%'], cnBoxPreset)
  assert.equal(cnBoxBanHit.reason, 'blacklist_hit')
  assert.equal(cnBoxBanHit.matchedBlacklist[0].keyword, '引爆附近的灵柩')

  const cnBoxQuantHit = evaluateMechanicAffixes(['内含物品的数量提高 55%'], cnBoxPreset)
  assert.equal(cnBoxQuantHit.satisfied, true)

  const intlDefaults = createDefaultMechanicRollerConfig('international')
  const intlHarvestPreset = intlDefaults.presets.find(p => p.id === 'preset-harvest-roots')
  assert.equal(
    evaluateMechanicAffixes(['85% increased Sacred Fauna spawn rate'], intlHarvestPreset).satisfied,
    true
  )
})

test('自动填充搜索排序：多词拆词、中英互搜、aliases 命中、黑名单危险词置顶与方案上下文排序', () => {
  const harvestPreset = createDefaultMechanicRollerConfig('cn').presets[0]
  const strongboxPreset = createDefaultMechanicRollerConfig('cn').presets[1]

  assert.equal(inferPresetMechanicCategory(harvestPreset), 'harvest_roots')
  assert.equal(inferPresetMechanicCategory(strongboxPreset), 'strongbox')

  // 1. 空输入聚焦上下文排序：花园方案优先花园非危险词，保险箱方案优先保险箱非危险词
  const harvestFocus = searchMechanicAffixSuggestions('', { mode: 'target', serverId: 'cn', preset: harvestPreset, limit: 20 })
  assert.equal(harvestFocus[0].category, 'harvest_roots')
  assert.equal(harvestFocus[0].danger, false)

  const boxFocus = searchMechanicAffixSuggestions('', { mode: 'target', serverId: 'cn', preset: strongboxPreset, limit: 20 })
  assert.equal(boxFocus[0].category, 'strongbox')
  assert.equal(boxFocus[0].danger, false)

  // 2. 黑名单空输入聚焦：danger 危险词条永远置顶
  const banFocus = searchMechanicAffixSuggestions('', { mode: 'blacklist', serverId: 'cn', preset: harvestPreset, limit: 15 })
  assert.equal(banFocus[0].danger, true)
  assert.equal(banFocus[1].danger, true)
  assert.ok(banFocus.slice(0, 5).every(item => item.danger === true))
  assert.ok(banFocus.slice(0, 3).some(item => item.keyword === '引爆附近的灵柩'))

  // 3. 多词空格拆词
  const multiToken = searchMechanicAffixSuggestions('神圣 生成', { mode: 'target', serverId: 'cn' })
  assert.ok(multiToken.length > 0)
  assert.equal(multiToken[0].id, 'hr-spawn-rate')

  // 4. aliases 口语词命中（尸爆、命能、复数）
  const ddHits = searchMechanicAffixSuggestions('尸爆', { mode: 'blacklist', serverId: 'cn' })
  assert.equal(ddHits[0].keyword, '引爆附近的灵柩')

  const lifeforceHits = searchMechanicAffixSuggestions('命能', { mode: 'target', serverId: 'cn' })
  assert.equal(lifeforceHits[0].id, 'hr-lifeforce-quantity')

  // 5. 中英双向互搜 + 区服自适应输出（完整带 # 词条）
  const cnSearchEn = searchMechanicAffixSuggestions('divination', { mode: 'target', serverId: 'cn' })
  assert.ok(cnSearchEn.some(item => item.id === 'sb-diviner-currency' && item.value === '内含可以兑换通货的命运卡'))

  const intlSearchCn = searchMechanicAffixSuggestions('生成率', { mode: 'target', serverId: 'international' })
  assert.equal(intlSearchCn[0].id, 'hr-spawn-rate')
  assert.equal(intlSearchCn[0].value, '#% increased Sacred Fauna spawn rate')

  const qtyHits = searchMechanicAffixSuggestions('quantity', { mode: 'target', serverId: 'international', preset: strongboxPreset })
  assert.equal(qtyHits[0].id, 'sb-quantity')
  assert.equal(qtyHits[0].value, '#% increased Quantity of Contained Items')
})

test('选中建议数值门槛联动、OCR 回显完整词条一键填入、去重与运行态保护', () => {
  // 1. 数值门槛联动
  const withVal = MAP_MECHANIC_AFFIX_SUGGESTIONS.find(item => item.id === 'hr-spawn-rate')
  const noVal = MAP_MECHANIC_AFFIX_SUGGESTIONS.find(item => item.id === 'hr-items-duplicated')

  // hasValue=true 且 operator='none' -> 切 '>=' 并预填 defaultValue
  const r1 = applyTargetSuggestionToRule(
    { keyword: '', operator: 'none', value: 0 },
    { ...withVal, value: withVal.patternCn }
  )
  assert.deepEqual(r1, { keyword: '神圣动物生成率提高 #%', operator: '>=', value: 65 })

  // hasValue=true 且用户已设自定义值 -> 保留用户已填数值和操作符
  const r2 = applyTargetSuggestionToRule(
    { keyword: '旧词', operator: '>', value: 78 },
    { ...withVal, value: withVal.patternCn }
  )
  assert.deepEqual(r2, { keyword: '神圣动物生成率提高 #%', operator: '>', value: 78 })

  // hasValue=false -> 自动切回 none
  const r3 = applyTargetSuggestionToRule(
    { keyword: '旧词', operator: '>=', value: 80 },
    { ...noVal, value: noVal.patternCn }
  )
  assert.deepEqual(r3, { keyword: '神圣动物掉落的物品被复制', operator: 'none', value: 0 })

  // 2. OCR 回显归类为完整 # 词条模板并提取精确数值
  const ocr1 = extractMechanicRuleFromOcrLine('神圣动物生成率提高 85%')
  assert.equal(ocr1.keyword, '神圣动物生成率提高 #%')
  assert.equal(ocr1.operator, '>=')
  assert.equal(ocr1.value, 85)

  // 含固定阶数数字时保留「3 阶」完整句，提取真实掉落数量 2 而非阶数 3
  const ocrTier = extractMechanicRuleFromOcrLine('3 阶神圣动物掉落 2 个额外通货物品')
  assert.equal(ocrTier.keyword, '3 阶神圣动物掉落 # 个额外通货物品')
  assert.equal(ocrTier.operator, '>=')
  assert.equal(ocrTier.value, 2)

  // 无数值词条
  const ocrNoNum = extractMechanicRuleFromOcrLine('引爆附近的灵柩')
  assert.equal(ocrNoNum.keyword, '引爆附近的灵柩')
  assert.equal(ocrNoNum.operator, 'none')
  assert.equal(ocrNoNum.value, 0)

  // 未知自定义新玩法词条：将数字折叠为 # 生成完整句，不截断成半截短语
  const ocrCustom = extractMechanicRuleFromOcrLine('新玩法掉落 3 个宝箱')
  assert.equal(ocrCustom.keyword, '新玩法掉落 # 个宝箱')
  assert.equal(ocrCustom.operator, '>=')
  assert.equal(ocrCustom.value, 3)

  const ocrCustomPct = extractMechanicRuleFromOcrLine('自定义词缀掉落率提高 42%')
  assert.equal(ocrCustomPct.keyword, '自定义词缀掉落率提高 #%')
  assert.equal(ocrCustomPct.operator, '>=')
  assert.equal(ocrCustomPct.value, 42)

  // 3. 一键填入目标组合（默认首启用组、空行复用、去重、运行态保护）
  const preset = {
    id: 'p-test',
    name: '测试方案',
    strategy: 'chaos',
    targetGroups: [
      { id: 'g-disabled', name: '已禁用组', enabled: false, matchMode: 'all', minMatches: 1, rules: [] },
      {
        id: 'g-enabled',
        name: '启用组',
        enabled: true,
        matchMode: 'all',
        minMatches: 1,
        rules: [{ id: 'empty-1', enabled: true, keyword: '', operator: 'none', value: 0 }]
      }
    ],
    blacklist: []
  }

  // 运行态拦截
  const blockedTarget = appendOcrLineToTargetGroup(preset, '神圣动物生成率提高 85%', { running: true })
  assert.equal(blockedTarget.ok, false)
  assert.equal(blockedTarget.reason, 'running')
  assert.equal(preset.targetGroups[1].rules[0].keyword, '')

  const blockedBan = appendOcrLineToBlacklist(preset, '引爆附近的灵柩', { running: true })
  assert.equal(blockedBan.ok, false)
  assert.equal(blockedBan.reason, 'running')
  assert.equal(preset.blacklist.length, 0)

  // 默认写入第一套启用组，并复用空行
  const filled = appendOcrLineToTargetGroup(preset, '神圣动物生成率提高 85%')
  assert.equal(filled.ok, true)
  assert.equal(filled.groupId, 'g-enabled')
  assert.equal(filled.reusedEmptyRow, true)
  assert.equal(preset.targetGroups[1].rules.length, 1)
  assert.equal(preset.targetGroups[1].rules[0].keyword, '神圣动物生成率提高 #%')
  assert.equal(preset.targetGroups[1].rules[0].operator, '>=')
  assert.equal(preset.targetGroups[1].rules[0].value, 85)

  // 重复点击去重
  const dupTarget = appendOcrLineToTargetGroup(preset, '神圣动物生成率提高 72%')
  assert.equal(dupTarget.ok, false)
  assert.equal(dupTarget.duplicate, true)
  assert.equal(preset.targetGroups[1].rules.length, 1)

  // 黑名单写入与去重
  const ban1 = appendOcrLineToBlacklist(preset, '被 1 个盗贼流放者守护')
  assert.equal(ban1.ok, true)
  assert.equal(ban1.keyword, '被 # 个盗贼流放者守护')
  assert.equal(preset.blacklist.length, 1)

  const banDup = appendOcrLineToBlacklist(preset, '被 2 个盗贼流放者守护')
  assert.equal(banDup.ok, false)
  assert.equal(banDup.duplicate, true)
  assert.equal(preset.blacklist.length, 1)

  // 验证前端模板：step=1、min=0、无任何「匹配词：」泄露、完整词条展示
  const tabSource = readRepo('src/domains/combat/MapMechanicRollerTab.vue')
  assert.match(tabSource, /<el-autocomplete/)
  assert.match(tabSource, /mechanic-affix-suggestion-popper/)
  assert.match(tabSource, /useGameLanguage/)
  assert.match(tabSource, /effectiveGameLanguageLabel/)
  assert.match(tabSource, /\+ 目标/)
  assert.match(tabSource, /\+ 黑名单/)
  assert.equal(/匹配词：/.test(tabSource), false, 'UI 严禁暴露“匹配词：”底层实现概念')
  assert.equal(/:step="5"/.test(tabSource), false, '目标数值阈值严禁硬编码 step=5')
  assert.match(tabSource, /v-model="rule\.value"[\s\S]*?:min="0"[\s\S]*?:step="1"/)
})

test('全站游戏生效语言判定：区服 × 国际服汉化状态实时联动与默认预设自适应', t => {
  assert.deepEqual([...GAME_LANGUAGES], ['zh-CN', 'zh-TW', 'en'])

  // 1. 国服恒为简体中文
  assert.equal(resolveEffectiveGameLanguage({ serverId: 'cn', localizationStatus: null }), 'zh-CN')
  assert.equal(resolveEffectiveGameLanguage({ serverId: 'cn', localizationStatus: { mode: null, mappingState: 'none' } }), 'zh-CN')

  // 2. 国际服开启简体汉化 -> 简体中文
  assert.equal(resolveEffectiveGameLanguage({
    serverId: 'international',
    localizationStatus: { supported: true, mode: 'simplified', mappingState: 'active', resourceVersion: '2026.12' }
  }), 'zh-CN')

  // 3. 国际服切换官方繁体 -> 繁体中文（官方繁体不依赖简体 mappingState）
  assert.equal(resolveEffectiveGameLanguage({
    serverId: 'international',
    localizationStatus: { supported: true, mode: 'traditional', mappingState: 'none', scan: { applied: true, mode: 'traditional' } }
  }), 'zh-TW')

  // 4. 国际服未启用汉化 / 恢复英文原版 / 映射失效 -> 英文
  assert.equal(resolveEffectiveGameLanguage({ serverId: 'international', localizationStatus: null }), 'en')
  assert.equal(resolveEffectiveGameLanguage({
    serverId: 'international',
    localizationStatus: { supported: true, mode: null, mappingState: 'none', resourceVersion: '', scan: { applied: false } }
  }), 'en')
  assert.equal(resolveEffectiveGameLanguage({
    serverId: 'international',
    localizationStatus: { supported: true, mode: null, mappingState: 'unavailable', resourceVersion: '' }
  }), 'en')

  // 5. 国际服开启汉化态输入「火」必须联想出中文「爆炸」「施放烈炎风暴」而非英文
  const intlZhHuo = searchMechanicAffixSuggestions('火', {
    mode: 'target',
    serverId: 'international',
    localizationStatus: { supported: true, mode: 'simplified', mappingState: 'active', resourceVersion: 'r1' }
  })
  assert.ok(intlZhHuo.length >= 2)
  assert.ok(intlZhHuo.some(item => item.id === 'sb-explodes' && item.value === '爆炸' && item.displayTitle === '爆炸'))
  assert.ok(intlZhHuo.some(item => item.id === 'sb-firestorm' && item.value === '施放烈炎风暴'))
  assert.equal(intlZhHuo.every(item => item.language === 'zh-CN'), true)

  // 6. 国际服繁体态输入「火」联想繁体中文
  const intlTwHuo = searchMechanicAffixSuggestions('火', {
    mode: 'target',
    serverId: 'international',
    localizationStatus: { supported: true, mode: 'traditional', mappingState: 'none', scan: { applied: true, mode: 'traditional' } }
  })
  assert.ok(intlTwHuo.some(item => item.id === 'sb-firestorm' && item.value === '施放烈炎風暴'))

  // 7. 国际服英文原版态输入「火」联想英文并附带中文对照
  const intlEnHuo = searchMechanicAffixSuggestions('火', {
    mode: 'target',
    serverId: 'international',
    localizationStatus: { supported: true, mode: null, mappingState: 'none', scan: { applied: false } }
  })
  assert.ok(intlEnHuo.some(item => item.id === 'sb-explodes' && item.value === 'Explodes' && item.crossLanguageMatched === true))
  assert.ok(intlEnHuo.some(item => item.id === 'sb-firestorm' && item.value === 'Casts Firestorm' && item.secondaryExample.includes('烈炎风暴')))

  // 8. 默认预设跟随生效语言（写入完整带 # 词条）
  const intlCnPresets = createDefaultMechanicRollerPresets({
    serverId: 'international',
    localizationStatus: { mode: 'simplified', mappingState: 'active', resourceVersion: 'r1' }
  })
  assert.equal(intlCnPresets[0].targetGroups[0].rules[0].keyword, '神圣动物生成率提高 #%')
  assert.equal(intlCnPresets[1].blacklist[0].keyword, '引爆附近的灵柩')

  const intlTwPresets = createDefaultMechanicRollerPresets({
    serverId: 'international',
    localizationStatus: { mode: 'traditional', mappingState: 'none' }
  })
  assert.equal(intlTwPresets[0].targetGroups[0].rules[0].keyword, '神聖動物生成率提高 #%')
  assert.equal(intlTwPresets[1].blacklist[0].keyword, '引爆附近的靈柩')

  // 9. 响应式全局语言状态切换（无需重启）
  const storageMap = new Map()
  const prevStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: key => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, value) => storageMap.set(key, String(value)),
    removeItem: key => storageMap.delete(key)
  }
  t.after(() => {
    setGameLanguageContext({ serverId: 'cn', localizationStatus: null })
    if (prevStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prevStorage
  })

  setGameLanguageContext({ serverId: 'international', localizationStatus: null })
  assert.equal(effectiveGameLanguage.value, 'en')
  setActivePinia(createPinia())
  const store = useMapMechanicRollerStore()
  assert.equal(store.config.presets[0].targetGroups[0].rules[0].keyword, '#% increased Sacred Fauna spawn rate')

  // 动态切到国际服简体汉化，未修改的默认预设与生效语言实时响应
  applyLocalizationStatusSnapshot({ mode: 'simplified', mappingState: 'active', resourceVersion: 'r2' })
  assert.equal(effectiveGameLanguage.value, 'zh-CN')
  return Promise.resolve().then(() => {
    assert.equal(store.config.presets[0].targetGroups[0].rules[0].keyword, '神圣动物生成率提高 #%')
    // 动态恢复原版
    applyLocalizationStatusSnapshot({ mode: null, mappingState: 'none', resourceVersion: '', scan: { applied: false } })
    assert.equal(effectiveGameLanguage.value, 'en')
  })
})

test('多语言输入检测与简/繁/英跨语言检索联想', () => {
  assert.equal(detectMechanicInputLanguage('火'), 'zh-CN')
  assert.equal(detectMechanicInputLanguage('靈柩'), 'zh-TW')
  assert.equal(detectMechanicInputLanguage('firestorm'), 'en')
  assert.equal(detectMechanicInputLanguage('火 firestorm'), 'mixed')
  assert.equal(detectMechanicInputLanguage('   '), 'unknown')
  assert.equal(resolveMechanicSuggestionLanguage({ language: 'zh-TW' }), 'zh-TW')
  assert.equal(toSimplifiedMechanicText('引爆附近的靈柩與神聖動物數量'), '引爆附近的灵柩与神圣动物数量')

  // 1. 中文态下输入英文 firestorm / quantity -> 命中对应中文完整词条，且标注跨语言对照
  const zhSearchFirestorm = searchMechanicAffixSuggestions('firestorm', { mode: 'target', language: 'zh-CN' })
  assert.equal(zhSearchFirestorm[0].id, 'sb-firestorm')
  assert.equal(zhSearchFirestorm[0].value, '施放烈炎风暴')
  assert.equal(zhSearchFirestorm[0].crossLanguageMatched, true)
  assert.match(zhSearchFirestorm[0].secondaryExample, /Firestorm/)

  const zhSearchQuantity = searchMechanicAffixSuggestions('Quantity', { mode: 'target', language: 'zh-CN' })
  assert.ok(zhSearchQuantity.some(item => item.id === 'sb-quantity' && item.value === '内含物品的数量提高 #%' && item.crossLanguageMatched === true))
  assert.ok(zhSearchQuantity.some(item => item.id === 'hr-lifeforce-quantity' && item.value === '神圣动物掉落的命能数量提高 #%'))

  // 2. 英文态下输入简体与繁体中文 -> 命中对应英文完整词条
  const enSearchCn = searchMechanicAffixSuggestions('施放烈炎风暴', { mode: 'target', language: 'en' })
  assert.equal(enSearchCn[0].id, 'sb-firestorm')
  assert.equal(enSearchCn[0].value, 'Casts Firestorm')
  assert.equal(enSearchCn[0].crossLanguageMatched, true)

  // 3. 输入繁体中文「靈柩」「數量」「動物」在简/繁/英态均精准命中
  const twCorpse = searchMechanicAffixSuggestions('靈柩', { mode: 'blacklist', language: 'zh-CN' })
  assert.equal(twCorpse[0].id, 'sb-detonate-corpses')
  assert.equal(twCorpse[0].value, '引爆附近的灵柩')

  const twQty = searchMechanicAffixSuggestions('數量', { mode: 'target', language: 'zh-CN' })
  assert.ok(twQty.some(item => item.id === 'sb-quantity'))

  const twFauna = searchMechanicAffixSuggestions('神聖動物', { mode: 'target', language: 'en' })
  assert.ok(twFauna.some(item => item.id === 'hr-spawn-rate' && item.value === '#% increased Sacred Fauna spawn rate'))
})

test('JS 侧多语言检测、繁简归一、跨语言语义等价匹配、数值比较与单字防误扩边界', () => {
  assert.equal(detectMechanicTextLanguage('85% increased Sacred Fauna spawn rate'), 'en')
  assert.equal(detectMechanicTextLanguage('神聖動物生成率提高 85%'), 'zh-TW')
  assert.equal(detectMechanicCardLanguage(['85% increased Sacred Fauna spawn rate']), 'en')
  assert.equal(detectMechanicCardLanguage(['神圣动物生成率提高 85%']), 'zh')
  assert.equal(detectMechanicCardLanguage(['神圣动物生成率提高 85%', 'Casts Firestorm']), 'mixed')
  assert.equal(detectMechanicCardLanguage([]), 'unknown')

  // 1. 中文规则跨语言匹配英文 OCR 行并准确比较数值
  assert.equal(
    matchMechanicRule(
      { keyword: '神圣动物生成率提高', operator: '>=', value: 80 },
      ['85% increased Sacred Fauna spawn rate']
    ).matched,
    true
  )
  assert.equal(
    matchMechanicRule(
      { keyword: '神圣动物生成率提高', operator: '>=', value: 90 },
      ['85% increased Sacred Fauna spawn rate']
    ).matched,
    false
  )
  assert.equal(
    matchMechanicRule(
      { keyword: '爆炸', operator: 'none' },
      ['Explodes']
    ).matched,
    true
  )
  assert.equal(
    matchMechanicRule(
      { keyword: '施放烈炎风暴', operator: 'none' },
      ['Casts Firestorm']
    ).matched,
    true
  )

  // 2. 英文规则跨语言匹配简体 & 繁体 OCR 行并准确比较数值
  assert.equal(
    matchMechanicRule(
      { keyword: 'increased Quantity of Contained Items', operator: '>=', value: 50 },
      ['内含物品的数量提高 56%']
    ).matched,
    true
  )
  assert.equal(
    matchMechanicRule(
      { keyword: 'increased Quantity of Contained Items', operator: '>=', value: 50 },
      ['內含物品的數量提高 56%']
    ).matched,
    true
  )
  // 3 阶 / Tier 3 阶数不干扰真实掉落数量比较
  assert.equal(
    matchMechanicRule(
      { keyword: 'additional Currency Items', operator: '>=', value: 2 },
      ['3 阶神圣动物掉落 2 个额外通货物品']
    ).matched,
    true
  )
  assert.equal(
    matchMechanicRule(
      { keyword: 'additional Currency Items', operator: '>=', value: 3 },
      ['3 阶神圣动物掉落 2 个额外通货物品']
    ).matched,
    false
  )
  assert.equal(
    matchMechanicRule(
      { keyword: '个额外通货物品', operator: '>=', value: 3 },
      ['Tier 3 Sacred Fauna drop 2 additional Currency Items']
    ).matched,
    false
  )

  // 3. 繁体 OCR 匹配简体规则
  assert.equal(
    matchMechanicRule(
      { keyword: '神圣动物生成率提高', operator: '>=', value: 80 },
      ['神聖動物生成率提高 86%']
    ).matched,
    true
  )

  // 4. 黑名单跨语言一票否决（中文禁词否决英文卡、英文禁词否决繁体卡）
  const cnPreset = createDefaultMechanicRollerPresets('zh-CN')[1] // 保险箱示例（含中文黑名单 引爆附近的灵柩）
  const banEnCard = evaluateMechanicAffixes(
    ['Contains 6 additional Items', 'Detonates nearby Corpses'],
    cnPreset
  )
  assert.equal(banEnCard.satisfied, false)
  assert.equal(banEnCard.reason, 'blacklist_hit')
  assert.equal(banEnCard.matchedBlacklist[0].keyword, '引爆附近的灵柩')

  const enPreset = createDefaultMechanicRollerPresets('en')[1] // 英文保险箱示例（含英文黑名单 Detonates nearby corpses）
  const banTwCard = evaluateMechanicAffixes(
    ['內含 6 個額外物品', '引爆附近的靈柩'],
    enPreset
  )
  assert.equal(banTwCard.satisfied, false)
  assert.equal(banTwCard.reason, 'blacklist_hit')
  assert.equal(banTwCard.matchedBlacklist[0].keyword, 'Detonates nearby corpses')

  // 5. 单字与过短泛化词防误扩边界（严禁误扩到无关词条）
  assert.deepEqual(resolveMechanicEquivalentKeywords('的'), ['的'])
  assert.deepEqual(resolveMechanicEquivalentKeywords('火'), ['火'])
  assert.deepEqual(resolveMechanicEquivalentKeywords('a'), ['a'])
  assert.deepEqual(resolveMechanicEquivalentKeywords('of'), ['of'])
  assert.deepEqual(resolveMechanicEquivalentKeywords('数量'), ['数量'])
  assert.equal(matchMechanicRule({ keyword: '的', operator: 'none' }, ['Explodes']).matched, false)
  assert.equal(matchMechanicRule({ keyword: 'a', operator: 'none' }, ['神圣动物生成率提高 85%']).matched, false)

  // 6. 未收录于词库的自定义词条继续走归一化 + 繁简归一字面兜底匹配
  assert.equal(
    matchMechanicRule({ keyword: '自定義特殊詞綴', operator: '>=', value: 10 }, ['自定义特殊词缀 15%']).matched,
    true
  )
})

test('Python 侧多语言跨语言匹配、繁简归一、防误扩边界与英文卡片守卫/未鉴定/已腐化识别健壮性', () => {
  const pythonMultilangCheck = `
import sys
sys.path.insert(0, r"${path.join(ROOT, 'src/assets/scripts')}")
import map_mechanic_vision as mmv

# 1. 共享 JSON 词库真源加载
catalog_path = mmv.resolve_affix_catalog_path()
assert catalog_path is not None and catalog_path.is_file(), f"catalog not found: {catalog_path}"

# 2. 语言检测
assert mmv.detect_card_language(["85% increased Sacred Fauna spawn rate"]) == "en"
assert mmv.detect_card_language(["神圣动物生成率提高 85%"]) == "zh"
assert mmv.detect_card_language(["神圣动物生成率提高 85%", "Casts Firestorm"]) == "mixed"
assert mmv.detect_card_language([]) == "unknown"
assert mmv.detect_text_language("引爆附近的靈柩") == "zh-TW"

# 3. 跨语言匹配与数值比较（中规则 -> 英 OCR，英规则 -> 中/繁 OCR）
assert mmv.match_rule_against_lines(
    {"keyword": "神圣动物生成率提高", "operator": ">=", "value": 80},
    ["85% increased Sacred Fauna spawn rate"],
)["matched"] is True
assert mmv.match_rule_against_lines(
    {"keyword": "神圣动物生成率提高", "operator": ">=", "value": 90},
    ["85% increased Sacred Fauna spawn rate"],
)["matched"] is False
assert mmv.match_rule_against_lines(
    {"keyword": "爆炸", "operator": "none"},
    ["Explodes"],
)["matched"] is True
assert mmv.match_rule_against_lines(
    {"keyword": "施放烈炎风暴", "operator": "none"},
    ["Casts Firestorm"],
)["matched"] is True
assert mmv.match_rule_against_lines(
    {"keyword": "increased Quantity of Contained Items", "operator": ">=", "value": 50},
    ["內含物品的數量提高 58%"],
)["matched"] is True

# 阶数数字不干扰掉落数量
assert mmv.match_rule_against_lines(
    {"keyword": "additional Currency Items", "operator": ">=", "value": 2},
    ["3 阶神圣动物掉落 2 个额外通货物品"],
)["matched"] is True
assert mmv.match_rule_against_lines(
    {"keyword": "additional Currency Items", "operator": ">=", "value": 3},
    ["3 阶神圣动物掉落 2 个额外通货物品"],
)["matched"] is False
assert mmv.match_rule_against_lines(
    {"keyword": "个额外通货物品", "operator": ">=", "value": 3},
    ["Tier 3 Sacred Fauna drop 2 additional Currency Items"],
)["matched"] is False

# 4. 黑名单跨语言一票否决
en_eval = mmv.evaluate_affix_rules(
    ["Contains 6 additional Items", "Detonates nearby Corpses"],
    {
        "strategy": "scour_alch",
        "targetGroups": [{"id": "g1", "name": "额外", "enabled": True, "matchMode": "all", "rules": [{"enabled": True, "keyword": "个额外物品", "operator": ">=", "value": 5}]}],
        "blacklist": [{"enabled": True, "keyword": "引爆附近的灵柩"}],
    },
)
assert en_eval["satisfied"] is False and en_eval["reason"] == "blacklist_hit", en_eval

# 5. 单字与过短泛化词防误扩
assert mmv.resolve_equivalent_keywords("的") == ["的"]
assert mmv.resolve_equivalent_keywords("火") == ["火"]
assert mmv.resolve_equivalent_keywords("a") == ["a"]
assert mmv.resolve_equivalent_keywords("of") == ["of"]
assert mmv.resolve_equivalent_keywords("数量") == ["数量"]
assert mmv.match_rule_against_lines({"keyword": "的", "operator": "none"}, ["Explodes"])["matched"] is False
assert mmv.match_rule_against_lines({"keyword": "a", "operator": "none"}, ["神圣动物生成率提高 85%"])["matched"] is False

# 6. 英文游戏卡片正文行分类：固有守卫行 vs 可洗守卫蓝字词缀 vs Unidentified / Corrupted
en_box_lines = [
    {"text": "Guarded by packs of Monsters", "color": "white", "region": {"x": 10, "y": 8, "width": 200, "height": 18}},
    {"text": "Guarded by 1 Rogue Exiles", "color": "blue", "region": {"x": 10, "y": 42, "width": 200, "height": 18}},
    {"text": "55% increased Quantity of Contained Items", "color": "blue", "region": {"x": 10, "y": 64, "width": 240, "height": 18}},
    {"text": "Casts Firestorm", "color": "blue", "region": {"x": 10, "y": 86, "width": 160, "height": 18}},
]
cls_box = mmv.classify_body_lines(en_box_lines, divider_y=32)
assert cls_box["guardLines"] == ["Guarded by packs of Monsters"], cls_box
assert "Guarded by 1 Rogue Exiles" in cls_box["affixLines"], cls_box
assert "55% increased Quantity of Contained Items" in cls_box["affixLines"], cls_box
assert cls_box["unidentified"] is False and cls_box["corrupted"] is False

en_harvest_unid = [
    {"text": "Guarded by Sacred Fauna", "color": "white", "region": {"x": 10, "y": 8, "width": 200, "height": 18}},
    {"text": "Unidentified", "color": "red", "region": {"x": 10, "y": 44, "width": 120, "height": 18}},
]
cls_unid = mmv.classify_body_lines(en_harvest_unid, divider_y=30)
assert cls_unid["guardLines"] == ["Guarded by Sacred Fauna"], cls_unid
assert cls_unid["unidentified"] is True and cls_unid["corrupted"] is False, cls_unid
assert cls_unid["affixLines"] == [], cls_unid

en_corrupted = [
    {"text": "Guarded by Sacred Fauna", "color": "white", "region": {"x": 10, "y": 8, "width": 200, "height": 18}},
    {"text": "85% increased Sacred Fauna spawn rate", "color": "blue", "region": {"x": 10, "y": 40, "width": 240, "height": 18}},
    {"text": "Corrupted", "color": "red", "region": {"x": 10, "y": 72, "width": 100, "height": 18}},
]
cls_corr = mmv.classify_body_lines(en_corrupted, divider_y=28)
assert cls_corr["corrupted"] is True, cls_corr
assert cls_corr["guardLines"] == ["Guarded by Sacred Fauna"], cls_corr
assert cls_corr["affixLines"] == ["85% increased Sacred Fauna spawn rate"], cls_corr

print("PY_MULTILANG_TESTS_OK")
`
  const output = execFileSync(PYTHON_EXE, ['-c', pythonMultilangCheck], { encoding: 'utf8', timeout: 20000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_MULTILANG_TESTS_OK')
})


test('全部 63 条词库完整 # 模板规范、无残缺短语、零串台矩阵与精准位置数值提取', () => {
  assert.equal(MAP_MECHANIC_AFFIX_SUGGESTIONS.length, 63)
  const badTruncatedPrefixRe = /^(只稀有|只魔法|个额外|叠未知|件传奇|品质|额外的)/

  const instantiate = (example, val) => example.replace(/\(\s*\d+(?:\.\d+)?\s*[—–-]\s*\d+(?:\.\d+)?\s*\)/g, String(val))

  for (const item of MAP_MECHANIC_AFFIX_SUGGESTIONS) {
    assert.ok(item.patternCn && item.patternCn.trim().length > 0, `缺少 patternCn: ${item.id}`)
    assert.ok(item.patternTw && item.patternTw.trim().length > 0, `缺少 patternTw: ${item.id}`)
    assert.ok(item.patternEn && item.patternEn.trim().length > 0, `缺少 patternEn: ${item.id}`)
    assert.equal(badTruncatedPrefixRe.test(item.patternCn), false, `patternCn 出现残缺截断开头: ${item.id} -> ${item.patternCn}`)
    assert.ok(Array.isArray(item.distinctiveTokensCn) && item.distinctiveTokensCn.length > 0, `缺少 distinctiveTokensCn: ${item.id}`)
    assert.ok(Array.isArray(item.distinctiveTokensEn) && item.distinctiveTokensEn.length > 0, `缺少 distinctiveTokensEn: ${item.id}`)

    if (item.hasValue) {
      assert.equal(item.patternCn.includes('#'), true, `有数值词条 patternCn 必须含 #: ${item.id} -> ${item.patternCn}`)
      assert.equal(item.patternTw.includes('#'), true, `有数值词条 patternTw 必须含 #: ${item.id} -> ${item.patternTw}`)
      assert.equal(item.patternEn.includes('#'), true, `有数值词条 patternEn 必须含 #: ${item.id} -> ${item.patternEn}`)
    } else {
      assert.equal(item.patternCn.includes('#'), false, `无数值词条 patternCn 不应含 #: ${item.id}`)
      assert.equal(item.patternEn.includes('#'), false, `无数值词条 patternEn 不应含 #: ${item.id}`)
    }

    const val = item.defaultValue || 2
    const sampleCn = instantiate(item.exampleCn, val)
    const sampleEn = instantiate(item.exampleEn, val)
    assert.equal(
      matchMechanicRule({ keyword: item.patternCn, operator: item.hasValue ? '>=' : 'none', value: item.hasValue ? val : 0 }, [sampleCn]).matched,
      true,
      `patternCn 自匹配失败: ${item.id}`
    )
    assert.equal(
      matchMechanicRule({ keyword: item.patternEn, operator: item.hasValue ? '>=' : 'none', value: item.hasValue ? val : 0 }, [sampleEn]).matched,
      true,
      `patternEn 自匹配失败: ${item.id}`
    )

    // 全量 63×62 两两零串台校验
    for (const other of MAP_MECHANIC_AFFIX_SUGGESTIONS) {
      if (other.id === item.id) continue
      assert.equal(
        matchMechanicRule({ keyword: other.patternCn, operator: 'none' }, [sampleCn]).matched,
        false,
        `CN 串台: rule(${other.id}) 误命中 line(${item.id}): ${sampleCn}`
      )
      assert.equal(
        matchMechanicRule({ keyword: other.patternEn, operator: 'none' }, [sampleEn]).matched,
        false,
        `EN 串台: rule(${other.id}) 误命中 line(${item.id}): ${sampleEn}`
      )
    }
  }

  // 精准位置数值捕获：3 阶神圣动物掉落 2 个额外丝线 提取 2 而非 3
  const t3Threads = matchMechanicRule(
    { keyword: '3 阶神圣动物掉落 # 个额外丝线', operator: '>=', value: 2 },
    ['3 阶神圣动物掉落 2 个额外丝线']
  )
  assert.equal(t3Threads.matched, true)
  assert.deepEqual(t3Threads.values, [2])
  assert.equal(
    matchMechanicRule(
      { keyword: '3 阶神圣动物掉落 # 个额外丝线', operator: '>=', value: 3 },
      ['3 阶神圣动物掉落 2 个额外丝线']
    ).matched,
    false
  )

  // 内含的物品具有 +#% 的品质 提取 18
  const qualityHit = matchMechanicRule(
    { keyword: '内含的物品具有 +#% 的品质', operator: '>=', value: 15 },
    ['内含的物品具有 +18% 的品质']
  )
  assert.equal(qualityHit.matched, true)
  assert.deepEqual(qualityHit.values, [18])

  // 英文单复数兼容（Contains 1 additional Unique Item）
  const enSingular = matchMechanicRule(
    { keyword: 'Contains # additional Unique Items', operator: '>=', value: 1 },
    ['Contains 1 additional Unique Item']
  )
  assert.equal(enSingular.matched, true)
  assert.deepEqual(enSingular.values, [1])
})

test('JS 侧血条局部遮挡容错、折行长词缀拼接、防串台反例、自定义词条与旧配置向后兼容', () => {
  // 1. 左端/中部/右端遮挡与 1 字 OCR 错别字容错（正例）
  const positiveCases = [
    [{ keyword: '神圣动物生成率提高 #%', operator: '>=', value: 80 }, ['动物生成率提高 85%'], 85],
    [{ keyword: '神圣动物生成率提高 #%', operator: '>=', value: 80 }, ['生成率提高 85%'], 85],
    [{ keyword: '神圣动物生成率提高 #%', operator: '>=', value: 80 }, ['神圣动生成率提高 85%'], 85],
    [{ keyword: '神圣动物生成率提高 #%', operator: '>=', value: 80 }, ['神圣动物生成提高 85%'], 85],
    [{ keyword: '神圣动物生成率提高 #%', operator: '>=', value: 80 }, ['神圣动物生成率提 85%'], 85],
    [{ keyword: '神圣动物生成率提高 #%', operator: '>=', value: 80 }, ['神圣动物生或率提高 85%'], 85],
    [{ keyword: '3 阶神圣动物掉落 # 个额外丝线', operator: '>=', value: 2 }, ['神圣动物掉落 2 个额外丝线'], 2],
    [{ keyword: '3 阶神圣动物掉落 # 个额外丝线', operator: '>=', value: 2 }, ['动物掉落 2 个额外丝线'], 2],
    [{ keyword: '3 阶神圣动物掉落 # 个额外丝线', operator: '>=', value: 2 }, ['3 阶神圣动物掉 2 个额外丝线'], 2],
    [{ keyword: '神圣动物受到 # 个额外荒林鬼灵影响', operator: '>=', value: 400 }, ['神圣动物受到452荒林鬼灵影响'], 452],
    [{ keyword: '引爆附近的灵柩', operator: 'none', value: 0 }, ['爆附近的灵柩'], null],
    [{ keyword: '引爆附近的灵柩', operator: 'none', value: 0 }, ['引爆近的灵柩'], null],
    [{ keyword: '引爆附近的灵柩', operator: 'none', value: 0 }, ['引爆附近灵柩'], null],
    [{ keyword: '引爆附近的灵柩', operator: 'none', value: 0 }, ['引爆附近的灵'], null],
    [{ keyword: '开启后将你冰冻', operator: 'none', value: 0 }, ['后将你冰冻'], null],
    [{ keyword: '开启后将你冰冻', operator: 'none', value: 0 }, ['开启将你冰冻'], null],
    [{ keyword: '#% increased Sacred Fauna spawn rate', operator: '>=', value: 80 }, ['85% Fauna Spawn Rate'], 85],
    [{ keyword: '#% increased Sacred Fauna spawn rate', operator: '>=', value: 80 }, ['85% Sacred Fauna Spwn Rate'], 85],
    [{ keyword: 'Detonates nearby corpses', operator: 'none', value: 0 }, ['nearby corpses'], null],
    [{ keyword: 'Tier 3 Sacred Fauna drop # additional Threads', operator: '>=', value: 2 }, ['Tier 3 Sacred Fauna drp 2 additional Threads'], 2]
  ]
  for (const [rule, lines, expectedVal] of positiveCases) {
    const res = matchMechanicRule(rule, lines)
    assert.equal(res.matched, true, `预期命中但失败: rule=${rule.keyword} vs ${lines.join(' / ')}`)
    if (expectedVal !== null) {
      assert.equal(res.values[0], expectedVal, `提取数值错误: ${rule.keyword} -> ${JSON.stringify(res.values)}`)
    }
  }

  // 2. 折行长词缀合并匹配（实拍图重度遮挡折行还原）
  const realOccludedCard = [
    '神圣动物生成率提高 91%',
    '遭遇战完成时，鬼灵',
    '影响的怪物数量提高117%',
    '神圣动物受到452荒林鬼灵影响',
    '神圣动物为稀有的几率提高139%'
  ]
  const wrappedHit = matchMechanicRule(
    { keyword: '遭遇战完成时，区域内受荒林鬼灵影响的怪物数量提高 #%', operator: '>=', value: 100 },
    realOccludedCard
  )
  assert.equal(wrappedHit.matched, true)
  assert.deepEqual(wrappedHit.values, [117])

  // 3. 反例 / 防串台底线（必须全部拒判！）
  const negativeCases = [
    // 核心区分词被血条全盖死只剩公共前缀
    [{ keyword: '神圣动物生成率提高 #%', operator: '>=', value: 80 }, ['神圣动物提高 85%']],
    [{ keyword: '神圣动物怪物群规模提高 #%', operator: '>=', value: 80 }, ['神圣动物提高 85%']],
    [{ keyword: '神圣动物的物品稀有度提高 #%', operator: '>=', value: 80 }, ['神圣动物提高 85%']],
    // 同族词条严禁串台
    [{ keyword: '神圣动物生成率提高 #%', operator: '>=', value: 80 }, ['神圣动物怪物群规模提高 85%']],
    [{ keyword: '神圣动物为稀有的几率提高 #%', operator: '>=', value: 80 }, ['神圣动物为魔法的几率提高 85%']],
    [{ keyword: '3 阶神圣动物掉落 # 个额外丝线', operator: '>=', value: 2 }, ['3 阶神圣动物掉落 2 个额外通货物品']],
    [{ keyword: '开启后将你冰冻', operator: 'none', value: 0 }, ['开启后将你点燃']],
    [{ keyword: '施放烈炎风暴', operator: 'none', value: 0 }, ['施放闪电风暴']],
    [{ keyword: '内含 # 个额外物品', operator: '>=', value: 2 }, ['内含 3 个额外稀有物品']],
    // 极短词（<=3 字）保持严格匹配
    [{ keyword: '爆炸', operator: 'none', value: 0 }, ['爆']],
    // 数值被完全遮挡缺失时，数值门槛必须判 false（且绝不误抓 3 阶的 3）
    [{ keyword: '神圣动物生成率提高 #%', operator: '>=', value: 80 }, ['神圣动物生成率提高']],
    [{ keyword: '3 阶神圣动物掉落 # 个额外丝线', operator: '>=', value: 2 }, ['3 阶神圣动物掉落 个额外丝线']],
    // 独立两行完整词缀严禁跨行偷数值
    [{ keyword: '神圣动物生成率提高 #%', operator: '>=', value: 80 }, ['神圣动物生成率提高 20%', '神圣动物怪物群规模提高 95%']]
  ]
  for (const [rule, lines] of negativeCases) {
    const res = matchMechanicRule(rule, lines)
    assert.equal(res.matched, false, `严禁误命中反例: rule=${rule.keyword} vs ${lines.join(' / ')} -> ${JSON.stringify(res)}`)
  }

  // 4. 词库外自定义规则（带 # 与不带 # 长短语容错；极短词保持严格）
  assert.equal(matchMechanicRule({ keyword: '新玩法掉落 # 个宝箱', operator: '>=', value: 3 }, ['新玩法掉落 3 个宝箱']).matched, true)
  assert.equal(matchMechanicRule({ keyword: '新玩法掉落 # 个宝箱', operator: '>=', value: 3 }, ['玩法掉落 3 个宝箱']).matched, true)
  assert.equal(matchMechanicRule({ keyword: '神秘祭坛产出额外宝藏', operator: 'none' }, ['神秘祭坛产额外宝藏']).matched, true)
  assert.equal(matchMechanicRule({ keyword: '宝箱', operator: 'none' }, ['宝']).matched, false)

  // 5. 老用户旧配置无 # 短词 100% 向后兼容
  assert.equal(matchMechanicRule({ keyword: '生成率提高', operator: '>=', value: 80 }, ['神圣动物生成率提高 85%']).matched, true)
  assert.equal(matchMechanicRule({ keyword: '个额外丝线', operator: '>=', value: 2 }, ['3 阶神圣动物掉落 2 个额外丝线']).matched, true)
  assert.equal(matchMechanicRule({ keyword: '个额外丝线', operator: '>=', value: 3 }, ['3 阶神圣动物掉落 2 个额外丝线']).matched, false)
  assert.equal(matchMechanicRule({ keyword: '引爆附近的灵柩', operator: 'none' }, ['爆附近的灵柩']).matched, true)
})

test('Python 侧完整 # 模板、血条遮挡容错、折行拼接、防串台反例与绿血条像素检测抑制', () => {
  const pythonOcclusionCheck = `
import sys, numpy as np
sys.path.insert(0, r"${path.join(ROOT, 'src/assets/scripts')}")
import map_mechanic_vision as mmv

# 1. 精准 # 模板位置数值提取
res_t3 = mmv.match_rule_against_lines(
    {"keyword": "3 阶神圣动物掉落 # 个额外丝线", "operator": ">=", "value": 2},
    ["3 阶神圣动物掉落 2 个额外丝线"],
)
assert res_t3["matched"] is True and res_t3["values"] == [2.0], res_t3
assert mmv.match_rule_against_lines(
    {"keyword": "3 阶神圣动物掉落 # 个额外丝线", "operator": ">=", "value": 3},
    ["3 阶神圣动物掉落 2 个额外丝线"],
)["matched"] is False

res_q = mmv.match_rule_against_lines(
    {"keyword": "内含的物品具有 +#% 的品质", "operator": ">=", "value": 15},
    ["内含的物品具有 +18% 的品质"],
)
assert res_q["matched"] is True and res_q["values"] == [18.0], res_q

# 2. 血条遮挡正例（左/中/右/错字/英文）
positives = [
    ({"keyword": "神圣动物生成率提高 #%", "operator": ">=", "value": 80}, ["动物生成率提高 85%"], 85.0),
    ({"keyword": "神圣动物生成率提高 #%", "operator": ">=", "value": 80}, ["生成率提高 85%"], 85.0),
    ({"keyword": "神圣动物生成率提高 #%", "operator": ">=", "value": 80}, ["神圣动生成率提高 85%"], 85.0),
    ({"keyword": "神圣动物生成率提高 #%", "operator": ">=", "value": 80}, ["神圣动物生成提高 85%"], 85.0),
    ({"keyword": "3 阶神圣动物掉落 # 个额外丝线", "operator": ">=", "value": 2}, ["动物掉落 2 个额外丝线"], 2.0),
    ({"keyword": "神圣动物受到 # 个额外荒林鬼灵影响", "operator": ">=", "value": 400}, ["神圣动物受到452荒林鬼灵影响"], 452.0),
    ({"keyword": "引爆附近的灵柩", "operator": "none"}, ["爆附近的灵柩"], None),
    ({"keyword": "引爆附近的灵柩", "operator": "none"}, ["引爆附近灵柩"], None),
    ({"keyword": "开启后将你冰冻", "operator": "none"}, ["后将你冰冻"], None),
    ({"keyword": "#% increased Sacred Fauna spawn rate", "operator": ">=", "value": 80}, ["85% Fauna Spawn Rate"], 85.0),
    ({"keyword": "#% increased Sacred Fauna spawn rate", "operator": ">=", "value": 80}, ["85% Sacred Fauna Spwn Rate"], 85.0),
    ({"keyword": "Detonates nearby corpses", "operator": "none"}, ["nearby corpses"], None),
]
for rule, lines, expected in positives:
    r = mmv.match_rule_against_lines(rule, lines)
    assert r["matched"] is True, f"expected match: {rule} vs {lines} -> {r}"
    if expected is not None:
        assert r["values"] and abs(r["values"][0] - expected) < 1e-6, f"bad value: {rule} -> {r}"

# 3. 折行长词缀拼接
wrapped_lines = [
    "神圣动物生成率提高 91%",
    "遭遇战完成时，鬼灵",
    "影响的怪物数量提高117%",
    "神圣动物受到452荒林鬼灵影响",
    "神圣动物为稀有的几率提高139%",
]
res_wrap = mmv.match_rule_against_lines(
    {"keyword": "遭遇战完成时，区域内受荒林鬼灵影响的怪物数量提高 #%", "operator": ">=", "value": 100},
    wrapped_lines,
)
assert res_wrap["matched"] is True and res_wrap["values"] == [117.0], res_wrap

# 4. 反例 / 防串台底线
negatives = [
    ({"keyword": "神圣动物生成率提高 #%", "operator": ">=", "value": 80}, ["神圣动物提高 85%"]),
    ({"keyword": "神圣动物怪物群规模提高 #%", "operator": ">=", "value": 80}, ["神圣动物提高 85%"]),
    ({"keyword": "神圣动物生成率提高 #%", "operator": ">=", "value": 80}, ["神圣动物怪物群规模提高 85%"]),
    ({"keyword": "3 阶神圣动物掉落 # 个额外丝线", "operator": ">=", "value": 2}, ["3 阶神圣动物掉落 2 个额外通货物品"]),
    ({"keyword": "开启后将你冰冻", "operator": "none"}, ["开启后将你点燃"]),
    ({"keyword": "施放烈炎风暴", "operator": "none"}, ["施放闪电风暴"]),
    ({"keyword": "内含 # 个额外物品", "operator": ">=", "value": 2}, ["内含 3 个额外稀有物品"]),
    ({"keyword": "爆炸", "operator": "none"}, ["爆"]),
    ({"keyword": "神圣动物生成率提高 #%", "operator": ">=", "value": 80}, ["神圣动物生成率提高"]),
    ({"keyword": "3 阶神圣动物掉落 # 个额外丝线", "operator": ">=", "value": 2}, ["3 阶神圣动物掉落 个额外丝线"]),
]
for rule, lines in negatives:
    r = mmv.match_rule_against_lines(rule, lines)
    assert r["matched"] is False, f"unexpected cross-talk: {rule} vs {lines} -> {r}"

# 5. 视觉层绿血条像素检测与抑制：压暗绿血条并完好保留蓝紫词缀像素
synth = np.full((60, 200, 3), 8, dtype=np.uint8)
synth[20:26, 30:110] = (90, 210, 75)   # 模拟绿色召唤物血条
synth[35:45, 50:120] = (230, 140, 140) # 模拟 PoE 蓝紫词缀像素
has_bar, mask, blue_px = mmv._detect_healthbar_intrusion(synth)
assert has_bar is True and blue_px > 500, (has_bar, blue_px)
cleaned = mmv._build_healthbar_suppressed_body(synth, mask)
assert int(cleaned[22, 60, 1]) <= 12, "绿血条像素未被压暗"
assert int(cleaned[40, 80, 0]) >= 220, "蓝紫词缀像素被误伤"

# 无血条纯黑+蓝字帧不触发补跑
clean_frame = np.full((60, 200, 3), 8, dtype=np.uint8)
clean_frame[20:30, 40:120] = (230, 140, 140)
has_bar_clean, _, _ = mmv._detect_healthbar_intrusion(clean_frame)
assert has_bar_clean is False

print("PY_OCCLUSION_TESTS_OK")
`
  const output = execFileSync(PYTHON_EXE, ['-c', pythonOcclusionCheck], { encoding: 'utf8', timeout: 20000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_OCCLUSION_TESTS_OK')
})

test('Python 侧稀有黄字 vs 传奇橙棕字色域校准、通货栏强证据裁决与侧边血条防拉偏', () => {
  const pythonRarityCheck = `
import sys, numpy as np
sys.path.insert(0, r"${path.join(ROOT, 'src/assets/scripts')}")
import map_mechanic_vision as mmv

# 1. 合成稀有卡标题栏：左右雕花与上下边框故意设为偏棕橙（模拟 PoE 稀有暗金雕花），中央文字为亮黄 (#FFFF77)
rare_band = np.full((54, 300, 3), (12, 16, 22), dtype=np.uint8)
# 上下与左右 14% 涂成偏棕橙雕花色 (R=165, G=92, B=34 -> BGR=(34, 92, 165))
rare_band[:5, :] = (34, 92, 165)
rare_band[-5:, :] = (34, 92, 165)
rare_band[:, :42] = (34, 92, 165)
rare_band[:, -42:] = (34, 92, 165)
# 中央双行标题绘制亮黄稀有文字 (R=255, G=255, B=119 -> BGR=(119, 255, 255))
rare_band[11:21, 95:205] = (119, 255, 255)
rare_band[31:41, 105:195] = (119, 255, 255)
rare_r, rare_scores = mmv._classify_header_band_rarity(rare_band)
assert rare_r == "rare", (rare_r, rare_scores)
assert rare_scores["rare"] >= 0.75 and rare_scores["unique"] == 0.0, rare_scores

# 较暗压缩态稀有黄字 (R=205, G=198, B=122 -> BGR=(122, 198, 205)) + 偏棕边框也必须判 rare
rare_band_dim = rare_band.copy()
rare_band_dim[11:21, 95:205] = (122, 198, 205)
rare_band_dim[31:41, 105:195] = (122, 198, 205)
rare_dim_r, rare_dim_scores = mmv._classify_header_band_rarity(rare_band_dim)
assert rare_dim_r == "rare", (rare_dim_r, rare_dim_scores)

# 2. 合成传奇卡标题栏：真实深橙棕文字 (R=175, G=96, B=37 -> BGR=(37, 96, 175)) + 红铜边框，必须判 unique 并触发停机保护
unique_band = np.full((54, 300, 3), (10, 12, 18), dtype=np.uint8)
unique_band[:4, :] = (28, 76, 150)
unique_band[-4:, :] = (28, 76, 150)
unique_band[:, :42] = (28, 76, 150)
unique_band[:, -42:] = (28, 76, 150)
unique_band[11:21, 95:205] = (37, 96, 175)
unique_band[31:41, 105:195] = (37, 96, 175)
uniq_r, uniq_scores = mmv._classify_header_band_rarity(unique_band)
assert uniq_r == "unique", (uniq_r, uniq_scores)
assert uniq_scores["unique"] >= 0.75, uniq_scores

# 无洗词通货（空栏、仅 wisdom 或仅 vaal）时保留 unique 并触发传奇停机保护
for no_roll_keys in ([], ["wisdom"], ["vaal"]):
    resolved_u = mmv.resolve_rarity_with_currency_evidence(uniq_r, uniq_scores, no_roll_keys)
    assert resolved_u == "unique", (no_roll_keys, resolved_u)
    dec_u = mmv.decide_next_action(
        {"found": True, "rarity": resolved_u, "unidentified": False, "corrupted": False, "affixLines": [], "currencies": []},
        {"strategy": "chaos", "targetGroups": []},
    )
    assert dec_u["stop"] is True and dec_u["stopCode"] == "unique_card", dec_u

# 3. 通货栏强证据裁决（游戏规则级 100% 兜底）
# 3.1 chaos / exalted -> 即使标题视觉被误判为 unique / magic / normal 也强制裁决为 rare
for rare_cur in (["chaos"], ["chaos", "scouring"], ["exalted"]):
    for bad_vis in ("unique", "magic", "normal"):
        r = mmv.resolve_rarity_with_currency_evidence(bad_vis, {"unique": 0.9}, rare_cur)
        assert r == "rare", (rare_cur, bad_vis, r)

# 3.2 alteration / augmentation / regal -> 强制裁决为 magic
for magic_cur in (["alteration"], ["augmentation"], ["regal"], ["alteration", "scouring"]):
    for bad_vis in ("unique", "rare", "normal"):
        r = mmv.resolve_rarity_with_currency_evidence(bad_vis, {"unique": 0.9}, magic_cur)
        assert r == "magic", (magic_cur, bad_vis, r)

# 3.3 alchemy / transmutation / chance / orb-of-chance -> 强制裁决为 normal
for norm_cur in (["alchemy"], ["transmutation"], ["chance"], ["orb-of-chance"]):
    for bad_vis in ("unique", "rare", "magic"):
        r = mmv.resolve_rarity_with_currency_evidence(bad_vis, {"rare": 0.9}, norm_cur)
        assert r == "normal", (norm_cur, bad_vis, r)

# 3.4 仅含 scouring -> 传奇与白色不可重铸，偏黄/偏橙一律归 rare（绝不判 unique），偏蓝归 magic
assert mmv.resolve_rarity_with_currency_evidence("unique", {"unique": 0.8, "rare": 0.1}, ["scouring"]) == "rare"
assert mmv.resolve_rarity_with_currency_evidence("rare", {"rare": 0.9}, ["scouring"]) == "rare"
assert mmv.resolve_rarity_with_currency_evidence("magic", {"magic": 0.9}, ["scouring"]) == "magic"
assert mmv.resolve_rarity_with_currency_evidence("normal", {"magic": 0.6, "rare": 0.1}, ["scouring"]) == "magic"
assert mmv.resolve_rarity_with_currency_evidence("normal", {"rare": 0.4, "magic": 0.05}, ["scouring"]) == "rare"

# 3.5 未鉴定 / 已腐化保留视觉稀有度，不被通货栏误改
assert mmv.resolve_rarity_with_currency_evidence("unique", {"unique": 0.9}, ["chaos"], unidentified=True) == "unique"
assert mmv.resolve_rarity_with_currency_evidence("unique", {"unique": 0.9}, ["chaos"], corrupted=True) == "unique"

# 4. 正文盒左侧紧邻召唤物绿血条时，_extract_body_box 精准裁剪左外沿血条列，不拉偏左边界
canvas = np.full((600, 1000, 3), (55, 85, 115), dtype=np.uint8)  # 模拟较亮沙漠背景
# 绘制真实纯黑正文盒 x=[420, 720], y=[220, 380] + 蓝紫词缀像素
canvas[220:380, 420:720] = (10, 10, 12)
for row_y in (245, 275, 305, 335, 360):
    canvas[row_y:row_y + 10, 455:685] = (230, 145, 145)
# 在卡片左外侧 x=[365, 405] 绘制密集召唤物绿血条，模拟实拍场景左侧血条粘连干扰
for bar_y in range(230, 365, 14):
    canvas[bar_y:bar_y + 6, 365:408] = (90, 215, 75)
body_box = mmv._extract_body_box(canvas, (360, 215, 725, 385))
assert body_box is not None, "侧边绿血条干扰下正文盒定位不应失败"
bx1, by1, bx2, by2 = body_box
assert abs(bx1 - 420) <= 6 and abs(bx2 - 720) <= 6, f"左/右边界被侧边血条拉偏: {body_box}"

print("PY_RARITY_AND_CURRENCY_TESTS_OK")
`
  const output = execFileSync(PYTHON_EXE, ['-c', pythonRarityCheck], { encoding: 'utf8', timeout: 20000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_RARITY_AND_CURRENCY_TESTS_OK')
})

test('全通货流转增强：已达标蓝/黄卡保护、白卡点金缺失保护、蓝卡混沌洗回退富豪与达标后可选收尾', () => {
  // 默认配置与旧配置归一化默认关闭达标后收尾
  const defaultCfg = createDefaultMechanicRollerConfig('cn')
  for (const preset of defaultCfg.presets) {
    assert.equal(preset.applyRegalOnMatch, false)
    assert.equal(preset.applyVaalOnMatch, false)
  }
  const legacyNormalized = normalizeMechanicRollerConfig({
    presets: [{ id: 'p-old', name: '旧方案', strategy: 'alteration', targetGroups: [{ name: '组1', rules: [{ keyword: '生成率提高 #%', operator: '>=', value: 80 }] }] }]
  })
  assert.equal(legacyNormalized.presets[0].applyRegalOnMatch, false)
  assert.equal(legacyNormalized.presets[0].applyVaalOnMatch, false)

  const makePreset = (strategy, extra = {}) => ({
    strategy,
    smartAugment: true,
    applyRegalOnMatch: false,
    applyVaalOnMatch: false,
    targetGroups: [
      {
        id: 'g1',
        name: '高生成率',
        enabled: true,
        matchMode: 'all',
        rules: [{ enabled: true, keyword: '神圣动物生成率提高 #%', operator: '>=', value: 80 }]
      }
    ],
    blacklist: [{ enabled: true, keyword: '引爆附近的灵柩' }],
    ...extra
  })

  // 1. 已达标保护优先：已达标蓝卡在 chaos / scour_alch / alteration 下均直接 matched 停机，绝不重铸洗毁
  for (const strategy of ['chaos', 'scour_alch', 'alteration']) {
    const dMagic = decideMechanicNextAction({
      found: true,
      rarity: 'magic',
      affixLines: ['神圣动物生成率提高 88%'],
      currencies: makeCurrencies('scouring', 'chaos', 'alteration', 'regal')
    }, makePreset(strategy))
    assert.equal(dMagic.stop, true, strategy)
    assert.equal(dMagic.stopCode, 'matched', strategy)

    const dRare = decideMechanicNextAction({
      found: true,
      rarity: 'rare',
      affixLines: ['神圣动物生成率提高 88%'],
      currencies: makeCurrencies('scouring', 'chaos', 'alteration')
    }, makePreset(strategy))
    assert.equal(dRare.stop, true, strategy)
    assert.equal(dRare.stopCode, 'matched', strategy)
  }

  // 命中黑名单时即使满足目标词缀也不判达标；且改造洗单词缀命中黑名单不浪费增幅石
  const dBanMagicAlt = decideMechanicNextAction({
    found: true,
    rarity: 'magic',
    affixLines: ['引爆附近的灵柩'],
    currencies: makeCurrencies('augmentation', 'alteration')
  }, makePreset('alteration'))
  assert.equal(dBanMagicAlt.action, 'click')
  assert.equal(dBanMagicAlt.currency, 'alteration')

  // 2. 白卡仅使用 alchemy；缺少 alchemy 时直接报缺 alchemy（不再回退已取消的高阶点金石）
  for (const strategy of ['chaos', 'scour_alch']) {
    const dAlch = decideMechanicNextAction({
      found: true,
      rarity: 'normal',
      affixLines: [],
      currencies: makeCurrencies('alchemy', 'transmutation')
    }, makePreset(strategy))
    assert.equal(dAlch.action, 'click', strategy)
    assert.equal(dAlch.currency, 'alchemy', strategy)

    const dNoAlch = decideMechanicNextAction({
      found: true,
      rarity: 'normal',
      affixLines: [],
      currencies: makeCurrencies('transmutation')
    }, makePreset(strategy))
    assert.equal(dNoAlch.stop, true, strategy)
    assert.equal(dNoAlch.stopCode, 'missing_currency', strategy)
    assert.equal(dNoAlch.missingCurrency, 'alchemy', strategy)
  }

  // 3. 蓝卡未达标：chaos 优先 scouring，缺 scouring 自动回退 regal；两者皆无报缺 scouring；scour_alch 仅用 scouring
  const dChaosMagicRegal = decideMechanicNextAction({
    found: true,
    rarity: 'magic',
    affixLines: ['神圣动物生成率提高 20%'],
    currencies: makeCurrencies('regal', 'alteration')
  }, makePreset('chaos'))
  assert.equal(dChaosMagicRegal.action, 'click')
  assert.equal(dChaosMagicRegal.currency, 'regal')

  const dChaosMagicScourFirst = decideMechanicNextAction({
    found: true,
    rarity: 'magic',
    affixLines: ['神圣动物生成率提高 20%'],
    currencies: makeCurrencies('regal', 'scouring')
  }, makePreset('chaos'))
  assert.equal(dChaosMagicScourFirst.currency, 'scouring')

  const dChaosMagicMissing = decideMechanicNextAction({
    found: true,
    rarity: 'magic',
    affixLines: ['神圣动物生成率提高 20%'],
    currencies: makeCurrencies('alteration')
  }, makePreset('chaos'))
  assert.equal(dChaosMagicMissing.stopCode, 'missing_currency')
  assert.equal(dChaosMagicMissing.missingCurrency, 'scouring')

  const dScourAlchMagicNoRegal = decideMechanicNextAction({
    found: true,
    rarity: 'magic',
    affixLines: ['神圣动物生成率提高 20%'],
    currencies: makeCurrencies('regal')
  }, makePreset('scour_alch'))
  assert.equal(dScourAlchMagicNoRegal.stopCode, 'missing_currency')
  assert.equal(dScourAlchMagicNoRegal.missingCurrency, 'scouring')

  // 4. 可选达标后收尾：applyRegalOnMatch（改造洗蓝卡）与 applyVaalOnMatch（全策略未腐化）
  const dAltRegal = decideMechanicNextAction({
    found: true,
    rarity: 'magic',
    affixLines: ['神圣动物生成率提高 88%'],
    currencies: makeCurrencies('regal', 'alteration')
  }, makePreset('alteration', { applyRegalOnMatch: true }))
  assert.equal(dAltRegal.action, 'click')
  assert.equal(dAltRegal.currency, 'regal')
  assert.equal(dAltRegal.postMatchAction, true)
  assert.equal(dAltRegal.stopAfterClick, true)

  const dAltRegalMissing = decideMechanicNextAction({
    found: true,
    rarity: 'magic',
    affixLines: ['神圣动物生成率提高 88%'],
    currencies: makeCurrencies('alteration')
  }, makePreset('alteration', { applyRegalOnMatch: true }))
  assert.equal(dAltRegalMissing.stop, true)
  assert.equal(dAltRegalMissing.stopCode, 'matched')
  assert.match(dAltRegalMissing.reason, /未找到富豪石/)

  const dChaosVaal = decideMechanicNextAction({
    found: true,
    rarity: 'rare',
    affixLines: ['神圣动物生成率提高 88%'],
    currencies: makeCurrencies('chaos', 'vaal')
  }, makePreset('chaos', { applyVaalOnMatch: true }))
  assert.equal(dChaosVaal.action, 'click')
  assert.equal(dChaosVaal.currency, 'vaal')
  assert.equal(dChaosVaal.postMatchAction, true)
  assert.equal(dChaosVaal.stopAfterClick, true)

  const dChaosVaalMissing = decideMechanicNextAction({
    found: true,
    rarity: 'rare',
    affixLines: ['神圣动物生成率提高 88%'],
    currencies: makeCurrencies('chaos')
  }, makePreset('chaos', { applyVaalOnMatch: true }))
  assert.equal(dChaosVaalMissing.stop, true)
  assert.equal(dChaosVaalMissing.stopCode, 'matched')
  assert.match(dChaosVaalMissing.reason, /未找到瓦尔宝珠/)

  // 改造洗同时开启富豪+瓦尔：先点富豪并标记 nextPostMatchCurrency='vaal'
  const dAltRegalAndVaal = decideMechanicNextAction({
    found: true,
    rarity: 'magic',
    affixLines: ['神圣动物生成率提高 88%'],
    currencies: makeCurrencies('regal', 'vaal')
  }, makePreset('alteration', { applyRegalOnMatch: true, applyVaalOnMatch: true }))
  assert.equal(dAltRegalAndVaal.action, 'click')
  assert.equal(dAltRegalAndVaal.currency, 'regal')
  assert.equal(dAltRegalAndVaal.postMatchAction, true)
  assert.equal(dAltRegalAndVaal.stopAfterClick, false)
  assert.equal(dAltRegalAndVaal.nextPostMatchCurrency, 'vaal')
})

test('Python 侧合成魔法蓝卡切分不吞标题、纯色判 magic、双端通货流转对称与收尾单次停机语义', () => {
  const pythonMagicAndFlowCheck = `
import sys, threading, numpy as np
sys.path.insert(0, r"${path.join(ROOT, 'src/assets/scripts')}")
import map_mechanic_vision as mmv
import map_mechanic_roller as mmr

# 1. 合成 1080p 魔法（蓝色）单行卡片：顶/底贯穿全宽蓝框线 + 左右蓝雕花 + 居中蓝标题 + 纯黑正文盒 + 1 条蓝词缀
# 同时在右侧放置一个“无卡片标题框线的暗底多行蓝字面板”（模拟打开背包后左移的地图词缀列表）验证不被误抢
canvas = np.full((1080, 1920, 3), (48, 76, 102), dtype=np.uint8)  # 暖黄沙漠背景

# 魔法蓝卡 x=[220, 510], 标题 y=[320, 354], 正文 y=[354, 434]
canvas[320:354, 220:510] = (28, 14, 10)          # 蓝黑标题底
canvas[320:324, 220:510] = (96, 62, 60)          # 顶蓝边框线（贯穿全宽）
canvas[352:354, 220:510] = (98, 68, 66)          # 底蓝边框线（贯穿全宽）
canvas[325:351, 224:252] = (145, 92, 88)         # 左蓝雕花
canvas[325:351, 478:506] = (145, 92, 88)         # 右蓝雕花
canvas[330:345, 295:435] = (235, 138, 138)       # 居中魔法蓝标题字
canvas[354:434, 220:510] = (10, 8, 8)            # 纯黑正文盒
canvas[368:382, 290:440] = (230, 140, 140)       # 守卫行蓝字
canvas[400:414, 255:475] = (232, 142, 142)       # 唯一词缀行蓝字

# 右侧模拟无框地图词缀列表 x=[1110, 1415], y=[260, 465]（多达 8 行蓝字但上方无卡片标题框）
canvas[260:465, 1110:1415] = (12, 12, 12)
for row_y in range(272, 452, 22):
    canvas[row_y:row_y + 11, 1160:1402] = (230, 142, 142)

loc = mmv.locate_mechanic_card(canvas)
assert loc is not None, "合成魔法蓝卡定位失败"
assert loc["rarity"] == "magic", f"纯色稀有度应为 magic: {loc}"
assert loc["rarityScores"]["magic"] >= 0.90 and loc["rarityScores"]["rare"] <= 0.05, loc["rarityScores"]
tr, br = loc["titleRegion"], loc["bodyRegion"]
assert abs(tr["x"] - 220) <= 6 and abs(tr["y"] - 320) <= 4, f"titleRegion 偏移: {tr}"
assert abs(br["y"] - 354) <= 4 and br["y"] == tr["y"] + tr["height"], f"bodyRegion 吞并或脱离标题: tr={tr} br={br}"

# 2. Python 侧全通货流转与 JS 严格对称校验
def cur(*keys):
    return [{"key": k, "name": mmv.CURRENCY_DISPLAY_NAMES.get(k, k), "confidence": 0.96, "center": {"x": 200 + i * 40, "y": 460}} for i, k in enumerate(keys)]

def preset(strategy, **extra):
    return {
        "strategy": strategy,
        "smartAugment": True,
        "applyRegalOnMatch": False,
        "applyVaalOnMatch": False,
        "targetGroups": [{"id": "g1", "name": "高生成率", "enabled": True, "matchMode": "all", "rules": [{"enabled": True, "keyword": "神圣动物生成率提高 #%", "operator": ">=", "value": 80}]}],
        "blacklist": [{"enabled": True, "keyword": "引爆附近的灵柩"}],
        **extra,
    }

# 2.1 已达标蓝/黄卡在全策略下均直接 matched 保护停机
for st in ("chaos", "scour_alch", "alteration"):
    for rar in ("magic", "rare"):
        dm = mmv.decide_next_action({"found": True, "rarity": rar, "unidentified": False, "corrupted": False, "affixLines": ["神圣动物生成率提高 90%"], "currencies": cur("scouring", "chaos", "alteration")}, preset(st))
        assert dm["stop"] is True and dm["stopCode"] == "matched", (st, rar, dm)

# 2.2 白卡优先使用 alchemy，缺少 alchemy 直接报缺 alchemy
for st in ("chaos", "scour_alch"):
    da = mmv.decide_next_action({"found": True, "rarity": "normal", "unidentified": False, "corrupted": False, "affixLines": [], "currencies": cur("alchemy")}, preset(st))
    assert da["action"] == "click" and da["currency"] == "alchemy", (st, da)
    dmiss = mmv.decide_next_action({"found": True, "rarity": "normal", "unidentified": False, "corrupted": False, "affixLines": [], "currencies": cur("transmutation")}, preset(st))
    assert dmiss["stopCode"] == "missing_currency" and dmiss["missingCurrency"] == "alchemy", (st, dmiss)

# 2.3 蓝卡未达标 chaos 缺 scouring 自动回退 regal，scour_alch 不使用 regal
d_regal = mmv.decide_next_action({"found": True, "rarity": "magic", "unidentified": False, "corrupted": False, "affixLines": ["生成的神圣动物数量提高 39%"], "currencies": cur("regal")}, preset("chaos"))
assert d_regal["action"] == "click" and d_regal["currency"] == "regal", d_regal
d_sa_miss = mmv.decide_next_action({"found": True, "rarity": "magic", "unidentified": False, "corrupted": False, "affixLines": ["生成的神圣动物数量提高 39%"], "currencies": cur("regal")}, preset("scour_alch"))
assert d_sa_miss["stopCode"] == "missing_currency" and d_sa_miss["missingCurrency"] == "scouring", d_sa_miss

# 2.4 蓝卡单词缀 smartAugment 正常补增幅；命中黑名单不浪费增幅直接改造
d_aug = mmv.decide_next_action({"found": True, "rarity": "magic", "unidentified": False, "corrupted": False, "affixLines": ["生成的神圣动物数量提高 39%"], "currencies": cur("augmentation", "alteration")}, preset("alteration"))
assert d_aug["currency"] == "augmentation", d_aug
d_ban_alt = mmv.decide_next_action({"found": True, "rarity": "magic", "unidentified": False, "corrupted": False, "affixLines": ["引爆附近的灵柩"], "currencies": cur("augmentation", "alteration")}, preset("alteration"))
assert d_ban_alt["currency"] == "alteration", d_ban_alt

# 3. MapMechanicRollerSession 主循环达标后单次收尾点击（瓦尔 / 富豪 / 富豪+瓦尔）不循环直接 matched 停机
orig_analyze = mmr.analyze_mechanic_frame
try:
    bounds = {"left": 0, "top": 0, "right": 1920, "bottom": 1080}
    dummy_frame = np.zeros((1080, 1920, 3), dtype=np.uint8)

    # 3.1 单次瓦尔收尾：即使只点击 1 次也不再次进入洗词循环
    clicks_vaal = []
    events_vaal = []
    mmr.analyze_mechanic_frame = lambda _f, anchor=None, engine=None: {
        "found": True,
        "cardRegion": {"x": 300, "y": 300, "width": 280, "height": 110},
        "bodyRegion": {"x": 300, "y": 334, "width": 280, "height": 76},
        "rarity": "rare",
        "unidentified": False,
        "corrupted": False,
        "titleLines": ["原始根须"],
        "guardLines": [],
        "statusLines": [],
        "affixLines": ["神圣动物生成率提高 90%"],
        "currencies": cur("chaos", "vaal"),
        "currencyKeys": ["chaos", "vaal"],
        "metrics": {},
    }
    sess_vaal = mmr.MapMechanicRollerSession(
        {"preset": preset("chaos", applyVaalOnMatch=True), "playSoundOnStop": False, "operation_delay_ms": 1, "afterClickDelayMs": 80, "fixed_timing": {"button_hold_ms": 1, "release_settle_ms": 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: events_vaal.append((ev, kw)),
        foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: (400, 360),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: clicks_vaal.append(1) or True,
        frame_capturer=lambda rect, grabber=None: dummy_frame,
    )
    res_vaal = sess_vaal.run_roll()
    assert res_vaal["success"] is True and res_vaal["stopCode"] == "matched" and res_vaal["operations"] == 1, res_vaal
    assert len(clicks_vaal) == 1 and "瓦尔宝珠" in res_vaal["reason"], res_vaal

    # 3.2 改造洗同时开启富豪+瓦尔：先点富豪，刷新后仅点 1 次瓦尔即 matched 停机（即使富豪后词条改变也不重洗）
    frame_idx = {"n": 0}
    clicks_rv = []
    clicked_currencies = []
    def mock_analyze_rv(_f, anchor=None, engine=None):
        frame_idx["n"] += 1
        if frame_idx["n"] == 1:
            return {
                "found": True,
                "cardRegion": {"x": 300, "y": 300, "width": 280, "height": 110},
                "bodyRegion": {"x": 300, "y": 334, "width": 280, "height": 76},
                "rarity": "magic",
                "unidentified": False,
                "corrupted": False,
                "titleLines": ["丰厚的鲜活根须"],
                "guardLines": [],
                "statusLines": [],
                "affixLines": ["神圣动物生成率提高 90%"],
                "currencies": cur("regal", "vaal"),
                "currencyKeys": ["regal", "vaal"],
                "metrics": {},
            }
        # 富豪后卡片变为稀有（模拟附加了黑名单词缀），验证绝不回退重铸，只补点 1 次瓦尔即完成
        return {
            "found": True,
            "cardRegion": {"x": 300, "y": 300, "width": 280, "height": 130},
            "bodyRegion": {"x": 300, "y": 354, "width": 280, "height": 76},
            "rarity": "rare",
            "unidentified": False,
            "corrupted": False,
            "titleLines": ["原始根须"],
            "guardLines": [],
            "statusLines": [],
            "affixLines": ["神圣动物生成率提高 90%", "引爆附近的灵柩"],
            "currencies": cur("scouring", "vaal"),
            "currencyKeys": ["scouring", "vaal"],
            "metrics": {},
        }

    mmr.analyze_mechanic_frame = mock_analyze_rv
    sess_rv = mmr.MapMechanicRollerSession(
        {"preset": preset("alteration", applyRegalOnMatch=True, applyVaalOnMatch=True), "playSoundOnStop": False, "operation_delay_ms": 1, "afterClickDelayMs": 80, "fixed_timing": {"button_hold_ms": 1, "release_settle_ms": 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: clicked_currencies.append(kw.get("currency")) if ev == "clicked" else None,
        foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: (400, 360),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: clicks_rv.append(1) or True,
        frame_capturer=lambda rect, grabber=None: dummy_frame,
    )
    res_rv = sess_rv.run_roll()
    assert res_rv["success"] is True and res_rv["stopCode"] == "matched" and res_rv["operations"] == 2, res_rv
    assert clicked_currencies == ["regal", "vaal"] and len(clicks_rv) == 2, (clicked_currencies, clicks_rv)
finally:
    mmr.analyze_mechanic_frame = orig_analyze

print("PY_MAGIC_CARD_AND_FLOW_TESTS_OK")
`
  const output = execFileSync(PYTHON_EXE, ['-c', pythonMagicAndFlowCheck], { encoding: 'utf8', timeout: 25000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_MAGIC_CARD_AND_FLOW_TESTS_OK')
})

test('Python 侧缺通货多帧防抖重试与安全移鼠、鉴定缓冲、丢卡全图回退及暗底/亮框/绿血条通货抗干扰', () => {
  const pythonRetryAndTrayCheck = `
import sys, threading, cv2, numpy as np
sys.path.insert(0, r"${path.join(ROOT, 'src/assets/scripts')}")
import map_mechanic_vision as mmv
import map_mechanic_roller as mmr

# 1. compute_safe_park_point 横向安全裕度 >= max(120, 0.5*card_w, 0.09*win_w)
bounds = {"left": 0, "top": 0, "right": 1920, "bottom": 1080}
narrow_card = {"x": 860, "y": 360, "width": 180, "height": 90}
px, py = mmr.compute_safe_park_point(narrow_card, bounds)
expected_margin = max(120, int(round(180 * 0.50)), int(round(1920 * 0.09)))
assert narrow_card["x"] - px >= expected_margin, (px, narrow_card, expected_margin)

# 2. 合成稀有黄卡 + 底部暗色地面 + 5 槽托盘（含悬停亮框与 6px 绿血条横穿混沌石）
canvas = np.full((1080, 1920, 3), (38, 46, 54), dtype=np.uint8)
# 标题栏 y=[320, 354], 正文 y=[354, 480], x=[760, 1050]
canvas[320:354, 760:1050] = (20, 22, 26)
canvas[320:323, 760:1050] = (55, 165, 200)
canvas[351:354, 760:1050] = (55, 165, 200)
canvas[324:351, 764:796] = (62, 168, 205)
canvas[324:351, 1014:1046] = (62, 168, 205)
canvas[330:345, 835:975] = (115, 238, 248)  # 亮黄稀有标题文字
canvas[354:480, 760:1050] = (10, 10, 10)
canvas[370:384, 830:980] = (232, 142, 142)  # 守卫行
canvas[404:418, 795:1015] = (232, 142, 142) # 词缀 1
canvas[430:444, 795:1015] = (232, 142, 142) # 词缀 2
canvas[454:468, 795:1015] = (232, 142, 142) # 词缀 3 (last_text_y = 467, 底留白 12px)

# 贴入官方 chaos 与 scouring 图标到 5 个通货槽，并在周边铺设 max_ch <= 20 暗色地面
templates = dict((k, art) for k, _n, art in mmv.load_currency_templates())
def paste_icon(dst, art, x, y, size=38, ring_bgr=(16, 16, 16)):
    w = max(8, int(round(size * art.shape[1] / art.shape[0])))
    scaled = cv2.resize(art, (w, size), interpolation=cv2.INTER_AREA)
    pad = 6
    dst[y - pad : y + size + pad, x - pad : x + w + pad] = ring_bgr
    dst[y : y + size, x : x + w] = (14, 14, 14)
    alpha = (scaled[:, :, 3:4].astype(np.float32) / 255.0)
    roi = dst[y : y + size, x : x + w].astype(np.float32)
    dst[y : y + size, x : x + w] = np.clip(roi * (1.0 - alpha) + scaled[:, :, :3].astype(np.float32) * alpha, 0, 255).astype(np.uint8)
    return x, y, w, size

# 2.1 暗色地面 + 5 槽防吞托盘（混合混沌/重铸/蓝改造/红瓦尔通货）
dark_tray = canvas.copy()
dark_tray[478:585, 720:1090] = (14, 16, 18)
for idx, k in enumerate(["chaos", "scouring", "alteration", "vaal", "chaos"]):
    paste_icon(dark_tray, templates[k], 776 + idx * 54, 490, size=38)
loc_dark = mmv.locate_mechanic_card(dark_tray)
assert loc_dark is not None, "暗底多槽卡片定位失败"
assert loc_dark["bodyRegion"]["height"] <= 136, f"暗底/5槽把托盘吞进 bodyRegion: {loc_dark['bodyRegion']}"
tr_d = loc_dark["trayRegion"]
icons_dark = mmv.detect_currency_icons_in_tray(
    dark_tray[tr_d["y"]:tr_d["y"]+tr_d["height"], tr_d["x"]:tr_d["x"]+tr_d["width"]],
    frame_height=1080,
)
dark_keys = [i["key"] for i in icons_dark]
assert dark_keys.count("chaos") >= 2 and "scouring" in dark_keys and "alteration" in dark_keys and "vaal" in dark_keys, icons_dark

# 2.2 悬停亮框外圈 (灰度 ~ 96) 不误杀混沌石
hover_img = canvas.copy()
cx, cy, cw, ch = paste_icon(hover_img, templates["chaos"], 860, 490, size=38, ring_bgr=(78, 96, 114))
paste_icon(hover_img, templates["scouring"], 922, 490, size=38, ring_bgr=(16, 16, 16))
loc_h = mmv.locate_mechanic_card(hover_img)
tr_h = loc_h["trayRegion"]
icons_h = mmv.detect_currency_icons_in_tray(
    hover_img[tr_h["y"]:tr_h["y"]+tr_h["height"], tr_h["x"]:tr_h["x"]+tr_h["width"]],
    frame_height=1080,
)
assert "chaos" in [i["key"] for i in icons_h], f"悬停亮框误杀混沌石: {icons_h}"

# 2.3 6px 绿色召唤物血条 (+1px 黑边) 横穿混沌石正中仍高置信检出
bar_img = canvas.copy()
cx, cy, cw, ch = paste_icon(bar_img, templates["chaos"], 860, 490, size=38)
paste_icon(bar_img, templates["scouring"], 922, 490, size=38)
mid_y = cy + ch // 2
bar_img[mid_y - 4 : mid_y + 4, cx - 20 : cx + cw + 20] = (12, 18, 12)
bar_img[mid_y - 3 : mid_y + 3, cx - 18 : cx + cw + 18] = (42, 168, 52)
loc_b = mmv.locate_mechanic_card(bar_img)
tr_b = loc_b["trayRegion"]
icons_b = mmv.detect_currency_icons_in_tray(
    bar_img[tr_b["y"]:tr_b["y"]+tr_b["height"], tr_b["x"]:tr_b["x"]+tr_b["width"]],
    frame_height=1080,
)
chaos_hits = [i for i in icons_b if i["key"] == "chaos"]
assert len(chaos_hits) == 1 and chaos_hits[0]["confidence"] >= 0.88, f"绿血条横穿漏检混沌石: {icons_b}"

# 3. MapMechanicRollerSession: missing_currency 多帧防抖重试 + 移鼠避让 + 真缺停机 + 鉴定缓冲 + 丢卡全图回退
orig_analyze = mmr.analyze_mechanic_frame
try:
    dummy_frame = np.zeros((1080, 1920, 3), dtype=np.uint8)
    preset = {
        "strategy": "chaos",
        "targetGroups": [{"id": "g1", "name": "高生成率", "enabled": True, "matchMode": "all", "rules": [{"enabled": True, "keyword": "神圣动物生成率提高 #%", "operator": ">=", "value": 80}]}],
        "blacklist": [],
    }
    def cur(*keys):
        return [{"key": k, "name": mmv.CURRENCY_DISPLAY_NAMES.get(k, k), "confidence": 0.96, "center": {"x": 880 + i * 50, "y": 510}} for i, k in enumerate(keys)]

    # 3.1 首帧漏检混沌石（光标在卡片上）-> 自动移鼠至安全点重扫，第 2 帧恢复检出混沌石点击，第 3 帧达标停机！
    cursor_state = {"pos": (880, 510)}
    cursor_moves = []
    clicks = []
    step_a = {"n": 0}
    def analyze_transient(_f, anchor=None, engine=None):
        step_a["n"] += 1
        if step_a["n"] == 1:
            return {
                "found": True, "cardRegion": {"x": 760, "y": 320, "width": 290, "height": 160},
                "bodyRegion": {"x": 760, "y": 354, "width": 290, "height": 126},
                "rarity": "rare", "unidentified": False, "corrupted": False,
                "titleLines": ["野性根须"], "guardLines": [], "statusLines": [],
                "affixLines": ["神圣动物生成率提高 20%"], "currencies": cur("scouring"), "currencyKeys": ["scouring"], "metrics": {},
            }
        if step_a["n"] == 2:
            return {
                "found": True, "cardRegion": {"x": 760, "y": 320, "width": 290, "height": 160},
                "bodyRegion": {"x": 760, "y": 354, "width": 290, "height": 126},
                "rarity": "rare", "unidentified": False, "corrupted": False,
                "titleLines": ["野性根须"], "guardLines": [], "statusLines": [],
                "affixLines": ["神圣动物生成率提高 20%"], "currencies": cur("chaos", "scouring"), "currencyKeys": ["chaos", "scouring"], "metrics": {},
            }
        return {
            "found": True, "cardRegion": {"x": 760, "y": 320, "width": 290, "height": 160},
            "bodyRegion": {"x": 760, "y": 354, "width": 290, "height": 126},
            "rarity": "rare", "unidentified": False, "corrupted": False,
            "titleLines": ["野性根须"], "guardLines": [], "statusLines": [],
            "affixLines": ["神圣动物生成率提高 92%"], "currencies": cur("chaos", "scouring"), "currencyKeys": ["chaos", "scouring"], "metrics": {},
        }
    mmr.analyze_mechanic_frame = analyze_transient
    sess_a = mmr.MapMechanicRollerSession(
        {"preset": preset, "playSoundOnStop": False, "operation_delay_ms": 1, "afterClickDelayMs": 80, "maxMissingCurrencyRounds": 3, "missingCurrencyRetryDelayMs": 15, "fixed_timing": {"button_hold_ms": 1, "release_settle_ms": 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: cursor_state["pos"],
        cursor_setter=lambda x, y: (cursor_state.__setitem__("pos", (x, y)), cursor_moves.append((x, y)), True)[2],
        click_sender=lambda h, r: clicks.append(1) or True,
        frame_capturer=lambda rect, grabber=None: dummy_frame,
    )
    res_a = sess_a.run_roll()
    assert res_a["stopCode"] == "matched" and res_a["operations"] == 1 and len(clicks) == 1, (res_a, clicks)
    assert len(cursor_moves) >= 1 and cursor_moves[0][0] < 760 - 120, f"首帧缺通货重试应先移鼠到卡片外安全点: {cursor_moves}"

    # 3.2 连续 3 帧真缺混沌石 -> 复核满 3 次后以 missing_currency 正常停机
    step_b = {"n": 0}
    def analyze_truly_missing(_f, anchor=None, engine=None):
        step_b["n"] += 1
        return {
            "found": True, "cardRegion": {"x": 760, "y": 320, "width": 290, "height": 160},
            "bodyRegion": {"x": 760, "y": 354, "width": 290, "height": 126},
            "rarity": "rare", "unidentified": False, "corrupted": False,
            "titleLines": ["野性根须"], "guardLines": [], "statusLines": [],
            "affixLines": ["神圣动物生成率提高 20%"], "currencies": cur("scouring"), "currencyKeys": ["scouring"], "metrics": {},
        }
    mmr.analyze_mechanic_frame = analyze_truly_missing
    sess_b = mmr.MapMechanicRollerSession(
        {"preset": preset, "playSoundOnStop": False, "operation_delay_ms": 1, "afterClickDelayMs": 80, "maxMissingCurrencyRounds": 3, "missingCurrencyRetryDelayMs": 15, "fixed_timing": {"button_hold_ms": 1, "release_settle_ms": 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: (400, 400),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: True,
        frame_capturer=lambda rect, grabber=None: dummy_frame,
    )
    res_b = sess_b.run_roll()
    assert res_b["stopCode"] == "missing_currency" and step_b["n"] == 3 and res_b["operations"] == 0, (res_b, step_b)

    # 3.3 点击 wisdom 鉴定等待 >= 280ms 且 operations>=1 连续丢卡最后一次回退 anchor=None 全图定位找回卡片
    step_c = {"n": 0}
    sleep_calls = []
    anchors_seen = []
    def analyze_wisdom_then_expand(_f, anchor=None, engine=None):
        anchors_seen.append(anchor)
        step_c["n"] += 1
        if step_c["n"] == 1:
            return {
                "found": True, "cardRegion": {"x": 860, "y": 360, "width": 180, "height": 90},
                "bodyRegion": {"x": 860, "y": 394, "width": 180, "height": 56},
                "rarity": "rare", "unidentified": True, "corrupted": False,
                "titleLines": ["鲜活根须"], "guardLines": [], "statusLines": ["未鉴定"],
                "affixLines": [], "currencies": cur("wisdom"), "currencyKeys": ["wisdom"], "metrics": {},
            }
        # 鉴定后局部锚点丢失，仅当 anchor is None 全图回退时找回
        if anchor is not None:
            return {"found": False, "metrics": {}}
        return {
            "found": True, "cardRegion": {"x": 760, "y": 300, "width": 310, "height": 180},
            "bodyRegion": {"x": 760, "y": 354, "width": 310, "height": 126},
            "rarity": "rare", "unidentified": False, "corrupted": False,
            "titleLines": ["野性根须"], "guardLines": [], "statusLines": [],
            "affixLines": ["神圣动物生成率提高 95%"], "currencies": cur("chaos", "scouring"), "currencyKeys": ["chaos", "scouring"], "metrics": {},
        }
    mmr.analyze_mechanic_frame = analyze_wisdom_then_expand
    sess_c = mmr.MapMechanicRollerSession(
        {"preset": preset, "playSoundOnStop": False, "operation_delay_ms": 1, "afterClickDelayMs": 120, "maxNotFoundRounds": 2, "fixed_timing": {"button_hold_ms": 1, "release_settle_ms": 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: (880, 400),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: True,
        frame_capturer=lambda rect, grabber=None: dummy_frame,
    )
    sess_c._interruptible_sleep = lambda sec: (sleep_calls.append(sec), (True, None, None))[1]
    res_c = sess_c.run_roll()
    assert res_c["stopCode"] == "matched" and res_c["operations"] == 1, res_c
    assert sleep_calls and sleep_calls[0] >= 0.28, f"点击 wisdom 后等待缓冲应 >= 280ms: {sleep_calls}"
    assert None in anchors_seen[1:], f"operations>=1 丢卡最后一次应回退 anchor=None 全图扫描: {anchors_seen}"
finally:
    mmr.analyze_mechanic_frame = orig_analyze

print("PY_RETRY_AND_TRAY_HARDENING_OK")
`
  const output = execFileSync(PYTHON_EXE, ['-c', pythonRetryAndTrayCheck], { encoding: 'utf8', timeout: 30000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_RETRY_AND_TRAY_HARDENING_OK')
})

test('MechanicFeedbackOverlayManager 无焦点穿透浮窗、MapMechanicRollerManager 停机反馈联动与生命周期清理', async () => {
  const createdWindows = []
  const timers = []
  class FakeBrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.title = options.title || ''
      this.bounds = null
      this.shownInactive = 0
      this.hidden = 0
      this.closed = false
      this.alwaysOnTopCalls = []
      this.ignoreMouseCalls = []
      this.focusableCalls = []
      this.sentMessages = []
      this.webContents = new EventEmitter()
      this.webContents.isLoadingMainFrame = () => false
      this.webContents.send = (channel, payload) => this.sentMessages.push({ channel, payload })
      createdWindows.push(this)
    }
    setTitle(t) { this.title = t }
    setAlwaysOnTop(flag, level) { this.alwaysOnTopCalls.push([flag, level]) }
    setFocusable(flag) { this.focusableCalls.push(flag) }
    setIgnoreMouseEvents(ignore, opts) { this.ignoreMouseCalls.push([ignore, opts]) }
    setContentProtection() {}
    loadURL() {}
    loadFile() {}
    setBounds(b) { this.bounds = b }
    showInactive() { this.shownInactive += 1 }
    hide() { this.hidden += 1 }
    isDestroyed() { return this.closed }
    close() { this.closed = true; this.emit('closed') }
  }

  const fakeScreen = {
    screenToDipRect: (_win, rect) => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }),
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } })
  }

  const bounds = mechanicFeedbackBounds({ left: 100, top: 40, right: 2020, bottom: 1120 }, fakeScreen, 'win32')
  assert.deepEqual(bounds, { x: 790, y: 66, width: 540, height: 82 })

  const overlay = new MechanicFeedbackOverlayManager({
    BrowserWindowClass: FakeBrowserWindow,
    screenApi: fakeScreen,
    resolveGameBounds: () => ({ left: 0, top: 0, right: 1920, bottom: 1080 }),
    platform: 'win32',
    setTimeoutFn: (fn, ms) => {
      const handle = { fn, ms, cleared: false, unref() {} }
      timers.push(handle)
      return handle
    },
    clearTimeoutFn: handle => { if (handle) handle.cleared = true }
  })

  // 验证缺通货与达标横幅构造
  const missingBanner = buildMechanicFeedbackBanner({
    event: 'stopped',
    lastStopCode: 'missing_currency',
    lastStopReason: '缺少对应通货（混沌石）',
    operations: 1
  })
  assert.equal(missingBanner.tone, 'alert')
  assert.match(missingBanner.title, /缺少对应通货（混沌石）/)

  const matchedBanner = buildMechanicFeedbackBanner({
    event: 'stopped',
    lastStopCode: 'matched',
    lastStopReason: '已洗出目标词条',
    operations: 7,
    lastDecision: { matchedGroupName: '高生成率单核' }
  })
  assert.equal(matchedBanner.tone, 'matched')
  assert.match(matchedBanner.title, /高生成率单核/)
  assert.match(matchedBanner.title, /共 7 次/)

  // 联动 MapMechanicRollerManager：started -> stopped(missing_currency) -> cleanup
  const child = new EventEmitter()
  child.pid = 8899
  child.killed = false
  child.exitCode = null
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kill = () => { child.killed = true }
  const writtenCmds = []
  child.stdin.on('data', chunk => {
    for (const line of String(chunk).split('\n').filter(Boolean)) {
      writtenCmds.push(JSON.parse(line))
    }
  })

  const statusEvents = []
  const manager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    automationLock: new AutomationLock(),
    feedbackOverlay: overlay,
    onStatus: payload => statusEvents.push(payload),
    resolveScriptPath: () => path.join(ROOT, 'src/assets/scripts/map_mechanic_roller.py'),
    spawnOperation: () => {
      setTimeout(() => child.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 5)
      return child
    },
    stopProcess: async () => { child.killed = true; child.exitCode = 0; return true }
  })

  const startRes = await manager.start({ config: createDefaultMechanicRollerConfig('cn') })
  assert.equal(startRes.success, true)
  assert.ok(startRes.status.statusSeq >= 1)

  child.stdout.write(`EVENT ${JSON.stringify({ event: 'started', maxOperations: 100 })}\n`)
  assert.equal(createdWindows.length, 1)
  const win = createdWindows[0]
  // 渲染层挂载完成并握手就绪后才投递首帧并启动隐藏计时器
  assert.equal(win.sentMessages.length, 0)
  assert.equal(timers.length, 0)
  overlay.markRendererReady(win.webContents)
  assert.equal(win.sentMessages.length, 1)
  assert.equal(win.sentMessages[0].channel, MECHANIC_FEEDBACK_CHANNEL)
  assert.equal(win.sentMessages[0].payload.tone, 'started')
  assert.equal(timers.length, 1)

  child.stdout.write(`EVENT ${JSON.stringify({
    event: 'stopped',
    stopCode: 'missing_currency',
    reason: '缺少对应通货（混沌石）',
    operations: 1
  })}\n`)

  assert.equal(win.title, WINDOW_TITLES.MECHANIC_ROLLER_FEEDBACK_OVERLAY)
  assert.equal(win.options.focusable, false)
  assert.equal(win.options.skipTaskbar, true)
  assert.deepEqual(win.alwaysOnTopCalls[0], [true, 'screen-saver'])
  assert.deepEqual(win.ignoreMouseCalls[0], [true, { forward: false }])
  assert.equal(win.sentMessages.length, 2)
  assert.equal(win.sentMessages[1].payload.tone, 'alert')
  assert.match(win.sentMessages[1].payload.title, /缺少对应通货（混沌石）/)

  // 触发自动隐藏计时器
  const activeTimer = timers.at(-1)
  assert.equal(activeTimer.cleared, false)
  activeTimer.fn()
  assert.equal(win.hidden, 1)

  // cleanup 时正确销毁窗口不留残留
  await manager.cleanup()
  assert.equal(win.closed, true)
})

test('mapMechanicRollerService 收到 stopped 弹对应提示且启动响应不覆盖先到达的 stopped 状态', async () => {
  setActivePinia(createPinia())
  const store = useMapMechanicRollerStore()

  // 1. resolveMechanicStopToast 映射校验
  assert.equal(resolveMechanicStopToast({ lastStopCode: 'matched', lastStopReason: '已命中' }).type, 'success')
  assert.equal(resolveMechanicStopToast({ lastStopCode: 'missing_currency', lastStopReason: '缺少对应通货（混沌石）' }).type, 'warning')
  assert.equal(resolveMechanicStopToast({ lastStopCode: 'poe2_blocked', lastStopReason: 'PoE2 拦截' }).type, 'error')
  assert.equal(resolveMechanicStopToast({ lastStopCode: 'user_stopped', lastStopReason: '已手动停止' }).type, 'info')

  const toasts = []
  const notifier = {
    success: msg => toasts.push({ type: 'success', msg }),
    warning: msg => toasts.push({ type: 'warning', msg }),
    error: msg => toasts.push({ type: 'error', msg }),
    info: msg => toasts.push({ type: 'info', msg })
  }

  let statusListener = null
  let resolveStartIpc = null
  const controller = createMapMechanicRollerController({
    combatApi: {
      onMechanicRollerStatus: cb => {
        statusListener = cb
        return () => { statusListener = null }
      },
      getMechanicRollerStatus: async () => null,
      startMechanicRoller: () => new Promise(resolve => { resolveStartIpc = resolve }),
      stopMechanicRoller: async () => ({ success: true, stopped: true })
    },
    getStore: () => store,
    getSettings: () => ({ operationDelayMs: 40, fixedTiming: {} }),
    canUseGameInput: () => true,
    notifier
  })

  await controller.initMapMechanicRoller()
  assert.equal(typeof statusListener, 'function')
  store.setEnabled(true)

  // 2. 启动竞态复现：startMechanicRoller 尚未返回，stopped(missing_currency, statusSeq=3) 先到达
  const startPromise = controller.startMapMechanicRoller()
  statusListener({
    event: 'stopped',
    status: 'idle',
    statusSeq: 3,
    operations: 1,
    lastStopCode: 'missing_currency',
    lastStopReason: '缺少对应通货（混沌石）'
  })

  assert.equal(store.status, 'idle')
  assert.equal(store.lastStopCode, 'missing_currency')
  assert.equal(store.lastStopReason, '缺少对应通货（混沌石）')
  assert.equal(toasts.length, 1)
  assert.deepEqual(toasts[0], { type: 'warning', msg: '缺少对应通货（混沌石）' })

  // 旧的 startMechanicRoller IPC 返回 status='starting', statusSeq=1，绝不能覆盖已停止状态或误弹“已启动”
  resolveStartIpc({
    success: true,
    status: {
      status: 'starting',
      statusSeq: 1,
      operations: 0,
      lastStopCode: '',
      lastStopReason: ''
    }
  })
  await startPromise

  assert.equal(store.status, 'idle')
  assert.equal(store.lastStopCode, 'missing_currency')
  assert.equal(store.lastStopReason, '缺少对应通货（混沌石）')
  assert.equal(toasts.length, 1)

  // 3. 达标停机事件弹出成功提示
  statusListener({
    event: 'stopped',
    status: 'idle',
    statusSeq: 6,
    operations: 8,
    lastStopCode: 'matched',
    lastStopReason: '已洗出目标词条（命中组合「高生成率单核」）'
  })
  assert.equal(toasts.length, 2)
  assert.equal(toasts[1].type, 'success')
  assert.match(toasts[1].msg, /高生成率单核/)

  // 4. 直接调用 notifyMechanicRollerStopped 也能正确分发
  const manualToast = notifyMechanicRollerStopped({ lastStopCode: 'card_lost', lastStopReason: '卡片丢失' }, notifier)
  assert.equal(manualToast.type, 'warning')
  assert.equal(toasts.length, 3)

  controller.disposeMapMechanicRoller()
})

test('P0 #2 & P2 #7: 浅层安装路径解析不越界抛 IndexError，且常驻 worker probe 异常捕获后保持存活', () => {
  const pythonCheck = `
import io, json, sys, tempfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, r"${path.join(ROOT, 'src/assets/scripts')}")
import map_mechanic_vision as mmv
import map_mechanic_roller as mmr
import sanctum_rewards as sr

# 1. P0 #2: 模拟浅层安装目录（len(parents) == 2，如 D:\\流放助手\\resources）
class ShallowPath(type(Path())):
    pass

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    catalog_file = root / "map_mechanic_affix_catalog.json"
    catalog_file.write_text("{}", encoding="utf-8")
    currency_dir = root / "map-mechanic-currency"
    currency_dir.mkdir()
    (currency_dir / "manifest.json").write_text('{"entries":[]}', encoding="utf-8")

    # 构造一个 parents 长度严格为 2 的路径代理，验证既优先命中同级目录，缺失时也绝不抛 IndexError
    class ShallowScriptDir:
        def __init__(self, real_dir: Path, shallow_parents: tuple[Path, ...]):
            self._real = real_dir
            self.parents = shallow_parents
        def __truediv__(self, other):
            return self._real / other

    shallow_with_assets = ShallowScriptDir(root, (root.parent, Path(root.anchor)))
    assert len(shallow_with_assets.parents) == 2
    orig_dir = mmv._SCRIPT_DIR
    try:
        mmv._SCRIPT_DIR = shallow_with_assets
        assert mmv.resolve_affix_catalog_path() == catalog_file
        assert mmv.resolve_currency_asset_dir() == currency_dir

        # 资源缺失时也不得抛 IndexError（catalog 返回 None，currency 抛 FileNotFoundError）
        empty_dir = root / "isolated" / "empty_shallow"
        empty_dir.mkdir(parents=True)
        mmv._SCRIPT_DIR = ShallowScriptDir(empty_dir, (empty_dir.parent, Path(empty_dir.anchor)))
        assert mmv.resolve_affix_catalog_path() is None
        try:
            mmv.resolve_currency_asset_dir()
            raise AssertionError("expected FileNotFoundError")
        except FileNotFoundError:
            pass
    finally:
        mmv._SCRIPT_DIR = orig_dir

    # sanctum_rewards 在浅层路径下也不得抛 IndexError
    assert sr._resolve_currency_root().is_dir()

# 2. P2 #7: 常驻 worker 处理 cmd=probe 抛出未预期异常时，返回 probe_result(success=False) 并保持 worker 存活处理后续指令
emitted = []
probe_calls = {"n": 0}

class FakeSession:
    def __init__(self, config, stop_event=None, engine=None):
        self.config = config
    def run_probe(self):
        probe_calls["n"] += 1
        if probe_calls["n"] == 1:
            raise RuntimeError("simulated rapidocr crash")
        return {"success": True, "observation": {"found": True, "rarity": "rare"}, "decision": {"action": "stop"}}

stdin_lines = "\\n".join([
    json.dumps({"cmd": "probe", "requestId": "req-err", "config": {}}),
    json.dumps({"cmd": "probe", "requestId": "req-ok", "config": {}}),
    json.dumps({"cmd": "shutdown"}),
]) + "\\n"

with patch.object(mmr, "get_ocr_engine", return_value=object()), \\
     patch.object(mmr, "MapMechanicRollerSession", FakeSession), \\
     patch.object(mmr, "emit", side_effect=lambda ev, **kw: emitted.append({"event": ev, **kw})), \\
     patch.object(sys, "stdin", io.StringIO(stdin_lines)):
    rc = mmr.run_worker_loop()

assert rc == 0, rc
probe_results = [e for e in emitted if e.get("event") == "probe_result"]
assert len(probe_results) == 2, emitted
assert probe_results[0]["requestId"] == "req-err"
assert probe_results[0]["success"] is False
assert "simulated rapidocr crash" in probe_results[0]["error"]
assert probe_results[1]["requestId"] == "req-ok"
assert probe_results[1]["success"] is True
assert probe_results[1]["observation"]["rarity"] == "rare"

print("PY_SHALLOW_AND_PROBE_RESILIENCE_OK")
`
  const output = execFileSync(PYTHON_EXE, ['-c', pythonCheck], { encoding: 'utf8', timeout: 30000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_SHALLOW_AND_PROBE_RESILIENCE_OK')
})

test('P1 #3: 冷启动 ensureWorker 期间触发 stop() 不下发 roll 且释放锁，stopping 宽限期拒绝 start/probe 重入', async () => {
  // 场景 A：冷启动等待 worker ready 期间调用 stop()
  {
    const child = new EventEmitter()
    child.pid = 7701
    child.killed = false
    child.exitCode = null
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => { child.killed = true; child.exitCode = 0; child.emit('close', 0) }
    const cmds = []
    child.stdin.on('data', chunk => {
      for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) cmds.push(JSON.parse(line))
    })

    const lock = new AutomationLock()
    const manager = new MapMechanicRollerManager({
      python: { detectPythonPath: () => 'fake-python.exe' },
      automationLock: lock,
      resolveScriptPath: () => 'fake_script.py',
      spawnOperation: () => child,
      stopProcess: async () => { child.kill(); return true }
    })

    const startPromise = manager.start({ config: createDefaultMechanicRollerConfig('cn') })
    assert.equal(manager.getStatus().status, 'starting')
    assert.equal(lock.getState().locked, true)

    // worker 尚未 ready，用户立即急停
    const stopRes = await manager.stop('shortcut')
    assert.equal(stopRes.success, true)
    assert.equal(stopRes.stopped, true)
    assert.equal(manager.getStatus().status, 'idle')
    assert.equal(lock.getState().locked, false)

    // 之后冷启动 worker 迟到就绪
    child.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`)
    const startRes = await startPromise
    assert.equal(startRes.success, false)
    assert.equal(startRes.cancelled, true)
    assert.equal(cmds.some(c => c.cmd === 'roll'), false, '冷启动被 stop 后绝不能补发 roll 指令')
    assert.equal(lock.getState().locked, false, '互斥锁必须保持已释放')
    assert.equal(manager.getStatus().status, 'idle')

    await manager.cleanup()
  }

  // 场景 B：stopping 宽限期内同步拦截并发 start() 与 probe()
  {
    const child = new EventEmitter()
    child.pid = 7702
    child.killed = false
    child.exitCode = null
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => { child.killed = true; child.exitCode = 0; child.emit('close', 0) }
    const cmds = []
    child.stdin.on('data', chunk => {
      for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) {
        const msg = JSON.parse(line)
        cmds.push(msg)
        if (msg.cmd === 'roll') {
          child.stdout.write(`EVENT ${JSON.stringify({ event: 'started', maxOperations: 50 })}\n`)
        }
        // 故意延迟响应 stop，让 manager 停留在 stopping 宽限期
      }
    })

    const lock = new AutomationLock()
    const manager = new MapMechanicRollerManager({
      python: { detectPythonPath: () => 'fake-python.exe' },
      automationLock: lock,
      resolveScriptPath: () => 'fake_script.py',
      spawnOperation: () => {
        setTimeout(() => child.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 5)
        return child
      },
      stopProcess: async () => { child.kill(); return true }
    })

    const started = await manager.start({ config: createDefaultMechanicRollerConfig('cn') })
    assert.equal(started.success, true)
    await new Promise(resolve => setTimeout(resolve, 15))
    assert.equal(manager.getStatus().status, 'running')

    const stopPromise = manager.stop('user')
    assert.equal(manager.getStatus().status, 'stopping')

    const reenterStart = await manager.start({ config: createDefaultMechanicRollerConfig('cn') })
    assert.equal(reenterStart.success, false)
    assert.equal(reenterStart.busy, true)
    assert.match(reenterStart.error, /正在停止/)

    const reenterProbe = await manager.probe({ config: createDefaultMechanicRollerConfig('cn') })
    assert.equal(reenterProbe.success, false)
    assert.equal(reenterProbe.busy, true)
    assert.match(reenterProbe.error, /正在停止/)

    // 放行 worker stopped 完成停机
    child.stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', stopCode: 'user_stopped', reason: '已手动停止', operations: 0 })}\n`)
    const stopRes = await stopPromise
    assert.equal(stopRes.success, true)
    assert.equal(manager.getStatus().status, 'idle')
    assert.equal(lock.getState().locked, false)

    await manager.cleanup()
  }
})

test('P1 #4 & P2 #6: 状态浮窗冷启动延迟就绪、hideTimer 推迟计时、提前隐藏取消与自定义急停热键透传', async () => {
  const createdWindows = []
  const timers = []
  class FakeBrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.title = options.title || ''
      this.bounds = null
      this.shownInactive = 0
      this.hidden = 0
      this.closed = false
      this.ignoreMouseCalls = []
      this.boundsHistory = []
      this.sentMessages = []
      this.webContents = new EventEmitter()
      this.webContents.isLoadingMainFrame = () => false
      this.webContents.send = (channel, payload) => this.sentMessages.push({ channel, payload })
      createdWindows.push(this)
    }
    setTitle(t) { this.title = t }
    setAlwaysOnTop() {}
    setFocusable() {}
    setIgnoreMouseEvents(ignore, opts) { this.ignoreMouseCalls.push([ignore, opts]) }
    setContentProtection() {}
    loadURL() {}
    loadFile() {}
    setBounds(b) { this.bounds = b; this.boundsHistory.push(b) }
    showInactive() { this.shownInactive += 1 }
    hide() { this.hidden += 1 }
    isDestroyed() { return this.closed }
    close() { this.closed = true; this.emit('closed') }
  }

  const fakeScreen = {
    screenToDipRect: (_win, rect) => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }),
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } })
  }

  // 1. P2 #6: 自定义急停热键文案校验（缺省 Alt+3 / payload / options / resolver）
  assert.equal(
    buildMechanicFeedbackBanner({ event: 'started' }).title,
    '玩法洗词已启动（按 Alt+3 急停）'
  )
  assert.equal(
    buildMechanicFeedbackBanner({ event: 'started', emergencyStopShortcut: 'Ctrl+Shift+X' }).title,
    '玩法洗词已启动（按 Ctrl+Shift+X 急停）'
  )
  assert.equal(
    buildMechanicFeedbackBanner({ event: 'started' }, { emergencyStopShortcut: 'F10' }).title,
    '玩法洗词已启动（按 F10 急停）'
  )

  const overlay = new MechanicFeedbackOverlayManager({
    BrowserWindowClass: FakeBrowserWindow,
    screenApi: fakeScreen,
    resolveGameBounds: () => ({ left: 0, top: 0, right: 1920, bottom: 1080 }),
    resolveEmergencyStopShortcut: () => 'F9',
    platform: 'win32',
    setTimeoutFn: (fn, ms) => {
      const handle = { fn, ms, cleared: false, unref() {} }
      timers.push(handle)
      return handle
    },
    clearTimeoutFn: handle => { if (handle) handle.cleared = true }
  })

  // 2. P1 #4: 冷启动期间未就绪时不发送、不提前消耗 hideTimer；连续更新覆盖仅投递最新帧
  const firstId = overlay.showForStatus({ event: 'started' })
  assert.ok(firstId)
  assert.equal(createdWindows.length, 1)
  const win = createdWindows[0]
  assert.equal(win.sentMessages.length, 0, '渲染组件未挂载就绪前不应提前发送首帧')
  assert.equal(win.shownInactive, 0, '渲染组件未挂载就绪前不应展示空白浮窗')
  assert.equal(timers.length, 0, '未送达前不应启动 hideTimer')

  // did-finish-load 晚于或早于懒加载组件挂载时，不绕过组件 ready 握手
  win.webContents.emit('did-finish-load')
  assert.equal(win.sentMessages.length, 0)
  assert.equal(timers.length, 0)

  // 非目标窗口 sender 握手被隔离忽略
  assert.equal(overlay.markRendererReady({}), null)
  assert.equal(win.sentMessages.length, 0)

  // 冷启动尚未就绪时发生连续更新，最新快照覆盖旧快照
  const secondId = overlay.showForStatus({ event: 'started', emergencyStopShortcut: 'Alt+9' })
  assert.ok(secondId > firstId)
  assert.equal(win.sentMessages.length, 0)
  assert.equal(timers.length, 0)

  // 组件挂载完成调用 markRendererReady -> 投递最新快照并此刻启动完整 hideTimer
  const pulled = overlay.markRendererReady(win.webContents)
  assert.equal(pulled.id, secondId)
  assert.equal(pulled.title, '玩法洗词已启动（按 Alt+9 急停）')
  assert.equal(win.sentMessages.length, 1)
  assert.equal(win.sentMessages[0].payload.id, secondId)
  assert.equal(win.shownInactive, 1)
  assert.equal(timers.length, 1)
  assert.equal(timers[0].ms, pulled.durationMs)

  // 触发 resolveEmergencyStopShortcut('F9') 兜底
  overlay.showForStatus({ event: 'started' })
  assert.equal(win.sentMessages.at(-1).payload.title, '玩法洗词已启动（按 F9 急停）')
  assert.equal(timers[0].cleared, true)
  assert.equal(timers.length, 2)

  // 3. 提前 hide() 取消尚未就绪的冷启动快照：窗口关闭后重新冷启动，在 ready 前调用 hide()
  overlay.close()
  const thirdId = overlay.showForStatus({ event: 'started' })
  assert.ok(thirdId)
  const win2 = createdWindows[1]
  overlay.hide(thirdId)
  assert.equal(overlay.markRendererReady(win2.webContents), null)
  assert.equal(win2.sentMessages.length, 0)
  assert.equal(timers.length, 2)

  // 4. controller 启动透传 settings.globalShortcuts.end 给 startMechanicRoller
  setActivePinia(createPinia())
  const store = useMapMechanicRollerStore()
  store.setEnabled(true)
  let capturedStartPayload = null
  const controller = createMapMechanicRollerController({
    combatApi: {
      onMechanicRollerStatus: () => () => {},
      getMechanicRollerStatus: async () => null,
      startMechanicRoller: async payload => {
        capturedStartPayload = payload
        return { success: true, status: { status: 'starting', statusSeq: 1 } }
      },
      stopMechanicRoller: async () => ({ success: true, stopped: true })
    },
    getStore: () => store,
    getSettings: () => ({
      operationDelayMs: 40,
      fixedTiming: {},
      globalShortcuts: { end: 'Ctrl+Alt+0' }
    }),
    canUseGameInput: () => true
  })
  await controller.startMapMechanicRoller({ silent: true })
  assert.equal(capturedStartPayload.emergencyStopShortcut, 'Ctrl+Alt+0')

  overlay.close()
})

test('Python 侧局部 ROI 追踪坐标换算、丢卡回退全图、快速切行 text_rec/Det 兜底、前置单次去血条、白卡零 OCR 与锁尺度缺通货回退', () => {
  const pythonPerfAndFastPathCheck = `
import sys, threading
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts').replace(/\\/g, '\\\\')}')
import map_mechanic_vision as v
import map_mechanic_roller as mmr

W, H = 2560, 1440
templates = {k: art for k, _n, art in v.load_currency_templates()}

def make_2k_card(lines, currencies, rarity='rare', cx=980, cy=420, green_bar=False):
    img = np.full((H, W, 3), (26, 28, 32), dtype=np.uint8)
    cw, hdr_h = 480, 42
    body_h = 34 + len(lines) * 32 + 24
    if rarity == 'rare':
        cv2.rectangle(img, (cx, cy), (cx + cw, cy + hdr_h), (28, 42, 54), -1)
        cv2.rectangle(img, (cx, cy), (cx + cw, cy + hdr_h), (70, 185, 225), 3)
        title_col = (255, 255, 119)
    else:
        cv2.rectangle(img, (cx, cy), (cx + cw, cy + hdr_h), (48, 48, 48), -1)
        cv2.rectangle(img, (cx, cy), (cx + cw, cy + hdr_h), (185, 185, 185), 3)
        title_col = (210, 210, 210)
    by1, by2 = cy + hdr_h, cy + hdr_h + body_h
    cv2.rectangle(img, (cx, by1), (cx + cw, by2), (8, 8, 8), -1)
    pil_img = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(pil_img)
    font_title = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 22)
    font_body = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 20)
    draw.text((cx + 180, cy + 8), '鲜活根须', font=font_title, fill=title_col)
    for idx, text in enumerate(lines):
        col = (200, 200, 200) if (idx == 0 and rarity == 'rare' and '由' in text) else (136, 136, 255)
        draw.text((cx + 28, by1 + 18 + idx * 32), text, font=font_body, fill=col)
    img = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)
    if green_bar:
        # 绿血条放在词缀行上方间隙与边沿，既触发去血条检测又保留完整可读蓝字
        gy = by1 + 18 + 2 * 32 - 8
        cv2.rectangle(img, (cx + 90, gy), (cx + 350, gy + 6), (45, 210, 55), -1)
    icon_h = 50
    ty = by2 + 12
    start_x = cx + (cw - len(currencies) * 64) // 2
    for idx, key in enumerate(currencies):
        art = templates[key]
        iw = int(round(icon_h * art.shape[1] / art.shape[0]))
        scaled = cv2.resize(art, (iw, icon_h), interpolation=cv2.INTER_AREA)
        ix = start_x + idx * 64
        cv2.rectangle(img, (ix - 6, ty - 6), (ix + iw + 6, ty + icon_h + 6), (14, 14, 16), -1)
        alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
        roi = img[ty:ty+icon_h, ix:ix+iw].astype(np.float32)
        img[ty:ty+icon_h, ix:ix+iw] = np.uint8(scaled[:, :, :3] * alpha + roi * (1.0 - alpha))
    return img

rare_lines = [
    '由神圣动物守卫',
    '额外包含 5 个通货物品',
    '神圣动物生成率提高 92%',
    '物品数量提高 48%',
    '额外包含 2 个命运卡',
]
img_rare = make_2k_card(rare_lines, ['chaos', 'scouring', 'exalted', 'vaal'], 'rare')
img_bar = make_2k_card(rare_lines, ['chaos', 'scouring', 'exalted', 'vaal'], 'rare', green_bar=True)
img_white = make_2k_card(['被 3 群怪物守护'], ['alchemy', 'transmutation', 'orb-of-chance', 'vaal'], 'normal')

engine = v.get_ocr_engine()
v.warmup_ocr_engine(engine)

# 1. 全图 vs 局部追踪 ROI 定位坐标严格一致，且不把 ROI 宽高误判为全屏 HUD 排除
full_obs = v.analyze_mechanic_frame(img_rare, engine=engine, include_title_ocr=True, fast_skip_body_ocr=False)
assert full_obs['found'] is True
cr = full_obs['cardRegion']
roi_rect = mmr._compute_tracking_roi(cr, W, H)
assert roi_rect is not None
ox, oy, rw, rh = roi_rect
roi_img = img_rare[oy:oy+rh, ox:ox+rw]
icon_sz = full_obs['currencies'][0]['iconSize']
anchor = (cr['x'] + cr['width'] / 2.0, cr['y'] + cr['height'] / 2.0)

hot_obs = v.analyze_mechanic_frame(
    roi_img,
    anchor=anchor,
    engine=engine,
    include_title_ocr=False,
    fast_skip_body_ocr=True,
    roi_offset=(ox, oy),
    full_frame_size=(W, H),
    hint_icon_size=icon_sz,
)
assert hot_obs['found'] is True
assert hot_obs['cardRegion'] == full_obs['cardRegion'], (hot_obs['cardRegion'], full_obs['cardRegion'])
assert hot_obs['titleLines'] == [], 'include_title_ocr=False 应跳过标题 OCR'
assert hot_obs['fastBodyOcr'] is True, '清晰黑底正文应走水平切行批量 text_rec 快路径'
assert hot_obs['affixLines'] == full_obs['affixLines'], (hot_obs['affixLines'], full_obs['affixLines'])
assert len(hot_obs['affixLineItems']) == len(hot_obs['affixLines'])
assert all(item['region'] and item['region']['x'] >= cr['x'] for item in hot_obs['affixLineItems'])

# 2. 自定义 mock 引擎（无 text_rec）自动无缝回退 Det+Rec 路径
call_cnt = {'n': 0}
def mock_det_only_engine(rgb):
    call_cnt['n'] += 1
    return ([[[[10, 10], [180, 10], [180, 32], [10, 32]], '神圣动物生成率提高 92%', 0.98]], None)
fallback_obs = v.analyze_mechanic_frame(roi_img, anchor=anchor, engine=mock_det_only_engine, include_title_ocr=False, roi_offset=(ox, oy), full_frame_size=(W, H), hint_icon_size=icon_sz)
assert fallback_obs['found'] is True and fallback_obs['fastBodyOcr'] is False and call_cnt['n'] == 1, (fallback_obs['fastBodyOcr'], call_cnt)

# 3. 血条入侵前置单次去血条：只调用 1 次批量 text_rec，不翻倍跑整卡原图+去血条两遍
rec_calls = {'n': 0}
orig_text_rec = engine.text_rec
class CountingEngine:
    def __call__(self, img, **kw):
        return engine(img, **kw)
    def text_rec(self, inp):
        rec_calls['n'] += 1
        return orig_text_rec(inp)

roi_bar = img_bar[oy:oy+rh, ox:ox+rw]
bar_obs = v.analyze_mechanic_frame(
    roi_bar,
    anchor=anchor,
    engine=CountingEngine(),
    include_title_ocr=False,
    fast_skip_body_ocr=True,
    roi_offset=(ox, oy),
    full_frame_size=(W, H),
    hint_icon_size=icon_sz,
)
assert bar_obs['found'] is True and bar_obs['healthbarSuppressed'] is True
assert rec_calls['n'] == 1, f'前置单次去血条只应跑 1 遍批量识别，实际 {rec_calls}'
assert any('神圣动物生成率提高' in line for line in bar_obs['affixLines']), bar_obs['affixLines']

# 4. 白卡零 OCR 快路径：跳过正文 OCR（ocrMs == 0 且 skippedBodyOcr=True），仍正确判 normal 并检出点金石
white_obs = v.analyze_mechanic_frame(img_white, engine=CountingEngine(), include_title_ocr=False, fast_skip_body_ocr=True, hint_icon_size=icon_sz)
assert white_obs['found'] is True and white_obs['skippedBodyOcr'] is True and white_obs['rarity'] == 'normal', white_obs
assert white_obs['metrics']['ocrMs'] == 0.0 and 'alchemy' in white_obs['currencyKeys'], white_obs['metrics']

# 5. 局部 ROI 丢卡自动回退全图 & 窄尺度缺通货回退全尺度扫描
bounds = {'left': 0, 'top': 0, 'right': W, 'bottom': H}
img_moved = make_2k_card(rare_lines, ['chaos', 'scouring', 'exalted', 'vaal'], 'rare', cx=1500, cy=520)
captured_rects = []
def capturer(rect, grabber=None):
    captured_rects.append(dict(rect))
    src = img_rare if len(captured_rects) == 1 else img_moved
    l, t, w, h = rect['left'], rect['top'], rect['width'], rect['height']
    return src[t:t+h, l:l+w]

preset_hit = {
    'strategy': 'chaos',
    'targetGroups': [{
        'id': 'g1', 'name': '双核', 'enabled': True, 'matchMode': 'all',
        'rules': [
            {'enabled': True, 'keyword': '神圣动物生成率提高', 'operator': '>=', 'value': 80},
            {'enabled': True, 'keyword': '物品数量提高', 'operator': '>=', 'value': 40},
        ]
    }],
    'blacklist': [],
}
# 构造第一帧未达标、第二帧卡片大幅平移导致 ROI 丢卡后自动回退全图并达标的场景
img_miss = make_2k_card(['由神圣动物守卫', '额外包含 5 个通货物品'], ['chaos', 'scouring'], 'rare', cx=700, cy=380)
step = {'n': 0}
def capturer_move(rect, grabber=None):
    captured_rects.append(dict(rect))
    l, t, w, h = rect['left'], rect['top'], rect['width'], rect['height']
    src = img_miss if step['n'] == 0 else img_moved
    return src[t:t+h, l:l+w]
def on_click(_h, _r):
    step['n'] += 1
    return True

captured_rects.clear()
sess = mmr.MapMechanicRollerSession(
    {'preset': preset_hit, 'playSoundOnStop': False, 'operation_delay_ms': 1, 'afterClickDelayMs': 80, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
    stop_event=threading.Event(),
    engine=engine,
    emit_fn=lambda ev, **kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: (800, 450),
    cursor_setter=lambda x, y: True,
    click_sender=on_click,
    frame_capturer=capturer_move,
)
sess._interruptible_sleep = lambda _sec: (True, None, None)
res = sess.run_roll()
assert res['stopCode'] == 'matched' and res['operations'] == 1, res
assert any(r['width'] < W and r['height'] < H for r in captured_rects), f'应使用局部 ROI 截图: {captured_rects}'
assert captured_rects[-1]['width'] == W and captured_rects[-1]['height'] == H, f'ROI 丢卡应自动回退全窗口截图: {captured_rects}'
assert len(res['matchedScreenRegions']) == 2, res['matchedScreenRegions']
assert all(r['left'] >= 1500 and r['top'] >= 520 for r in res['matchedScreenRegions']), res['matchedScreenRegions']

# 6. 锁定通货图标尺度加速（窄尺度缺通货时自动回退全尺度找回）
tray_reg = full_obs['trayRegion']
tray_bgr = img_rare[tray_reg['y']:tray_reg['y']+tray_reg['height'], tray_reg['x']:tray_reg['x']+tray_reg['width']]
wrong_hint_icons = v.detect_currency_icons_in_tray(tray_bgr, frame_height=H, hint_icon_size=40)
assert len(wrong_hint_icons) == 0, f'错误窄尺度应检出空: {wrong_hint_icons}'
rescanned = sess._rescan_tray_full_scale(img_rare, {**full_obs, 'currencies': [], 'currencyKeys': []}, roi_offset=(0, 0), full_h=H)
assert rescanned is not None and 'chaos' in rescanned['currencyKeys'], rescanned['currencyKeys']

print('PY_PERF_AND_FAST_PATH_OK')
`
  const output = execFileSync(PYTHON_EXE, ['-c', pythonPerfAndFastPathCheck], { encoding: 'utf8', timeout: 45000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_PERF_AND_FAST_PATH_OK')
})

test('Python 侧单条/多条/折行词缀 matchedScreenRegions 计算与补富豪/瓦尔收尾后坐标刷新及破坏清空', () => {
  const pythonMatchedRegionsCheck = `
import sys, threading
import numpy as np
sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts').replace(/\\/g, '\\\\')}')
import map_mechanic_vision as v
import map_mechanic_roller as mmr

# 1. 单条、多条与折行词缀外包框合并
affix_items = [
    {'text': '额外包含 5 个通货物品', 'region': {'x': 1020, 'y': 500, 'width': 220, 'height': 24}},
    {'text': '神圣动物生成率', 'region': {'x': 1040, 'y': 532, 'width': 160, 'height': 24}},
    {'text': '提高 92%', 'region': {'x': 1080, 'y': 560, 'width': 90, 'height': 24}},
    {'text': '物品数量提高 48%', 'region': {'x': 1030, 'y': 592, 'width': 190, 'height': 24}},
]
affix_lines = [it['text'] for it in affix_items]
preset = {
    'strategy': 'alteration',
    'applyRegalOnMatch': True,
    'applyVaalOnMatch': False,
    'targetGroups': [{
        'id': 'g1', 'name': '双词缀', 'enabled': True, 'matchMode': 'all',
        'rules': [
            {'enabled': True, 'keyword': '神圣动物生成率提高 #%', 'operator': '>=', 'value': 80},
            {'enabled': True, 'keyword': '物品数量提高 #%', 'operator': '>=', 'value': 40},
        ]
    }],
    'blacklist': [],
}
ev = v.evaluate_affix_rules(affix_lines, preset, rarity='rare', affix_line_items=affix_items)
assert ev['satisfied'] is True and len(ev['matchedRegions']) == 2, ev
# 第一条命中跨 [1, 2] 两行，应合并为一个外包框 x=1040, y=532, width=160, height=(560+24)-532=52
r0, r1 = ev['matchedRegions'][0], ev['matchedRegions'][1]
assert r0['lineIndices'] == [1, 2] and r0['x'] == 1040 and r0['y'] == 532 and r0['width'] == 160 and r0['height'] == 52, r0
assert r1['lineIndices'] == [3] and r1['x'] == 1030 and r1['y'] == 592 and r1['width'] == 190 and r1['height'] == 24, r1

# 2. 补富豪后词条平移 -> 收尾后自动重匹配并刷新到新的屏幕物理坐标
bounds = {'left': 100, 'top': 40, 'right': 2020, 'bottom': 1120}
dummy = np.zeros((1080, 1920, 3), dtype=np.uint8)
orig_analyze = mmr.analyze_mechanic_frame
try:
    call_i = {'n': 0}
    def mock_regal_shift(_f, anchor=None, engine=None, **_kw):
        call_i['n'] += 1
        if call_i['n'] == 1:
            return {
                'found': True, 'cardRegion': {'x': 600, 'y': 300, 'width': 300, 'height': 120},
                'bodyRegion': {'x': 600, 'y': 340, 'width': 300, 'height': 80},
                'rarity': 'magic', 'unidentified': False, 'corrupted': False,
                'titleLines': [], 'guardLines': [], 'statusLines': [],
                'affixLines': ['神圣动物生成率提高 92%', '物品数量提高 48%'],
                'affixLineItems': [
                    {'text': '神圣动物生成率提高 92%', 'region': {'x': 630, 'y': 350, 'width': 220, 'height': 24}},
                    {'text': '物品数量提高 48%', 'region': {'x': 650, 'y': 380, 'width': 180, 'height': 24}},
                ],
                'currencies': [{'key': 'regal', 'name': '富豪石', 'confidence': 0.96, 'center': {'x': 720, 'y': 450}, 'region': {'x': 700, 'y': 430, 'width': 40, 'height': 40}}],
                'currencyKeys': ['regal'], 'metrics': {},
            }
        # 富豪新增一行词缀使两条命中词缀整体下移 28px
        return {
            'found': True, 'cardRegion': {'x': 600, 'y': 286, 'width': 300, 'height': 148},
            'bodyRegion': {'x': 600, 'y': 340, 'width': 300, 'height': 94},
            'rarity': 'rare', 'unidentified': False, 'corrupted': False,
            'titleLines': [], 'guardLines': [], 'statusLines': [],
            'affixLines': ['额外包含 1 个通货物品', '神圣动物生成率提高 92%', '物品数量提高 48%'],
            'affixLineItems': [
                {'text': '额外包含 1 个通货物品', 'region': {'x': 630, 'y': 350, 'width': 220, 'height': 24}},
                {'text': '神圣动物生成率提高 92%', 'region': {'x': 630, 'y': 378, 'width': 220, 'height': 24}},
                {'text': '物品数量提高 48%', 'region': {'x': 650, 'y': 408, 'width': 180, 'height': 24}},
            ],
            'currencies': [], 'currencyKeys': [], 'metrics': {},
        }
    mmr.analyze_mechanic_frame = mock_regal_shift
    emitted = []
    sess = mmr.MapMechanicRollerSession(
        {'preset': preset, 'playSoundOnStop': False, 'operation_delay_ms': 1, 'afterClickDelayMs': 80, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev_name, **kw: emitted.append((ev_name, kw)),
        foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: (700, 360),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: True,
        frame_capturer=lambda rect, grabber=None: dummy,
    )
    sess._interruptible_sleep = lambda _s: (True, None, None)
    res = sess.run_roll()
    assert res['stopCode'] == 'matched' and res['operations'] == 1
    # 屏幕绝对坐标 = bounds.left(100)+x, bounds.top(40)+y -> y=378+40=418 和 y=408+40=448
    assert len(res['matchedScreenRegions']) == 2
    assert res['matchedScreenRegions'][0]['left'] == 730 and res['matchedScreenRegions'][0]['top'] == 418, res['matchedScreenRegions']
    assert res['matchedScreenRegions'][1]['left'] == 750 and res['matchedScreenRegions'][1]['top'] == 448, res['matchedScreenRegions']

    # 3. 补瓦尔腐化改变了卡片导致不再满足原规则 -> 清空 matchedScreenRegions，绝不画错位框
    preset_vaal = {**preset, 'strategy': 'chaos', 'applyRegalOnMatch': False, 'applyVaalOnMatch': True}
    call_v = {'n': 0}
    def mock_vaal_brick(_f, anchor=None, engine=None, **_kw):
        call_v['n'] += 1
        if call_v['n'] == 1:
            return {
                'found': True, 'cardRegion': {'x': 600, 'y': 300, 'width': 300, 'height': 120},
                'bodyRegion': {'x': 600, 'y': 340, 'width': 300, 'height': 80},
                'rarity': 'rare', 'unidentified': False, 'corrupted': False,
                'titleLines': [], 'guardLines': [], 'statusLines': [],
                'affixLines': ['神圣动物生成率提高 92%', '物品数量提高 48%'],
                'affixLineItems': [
                    {'text': '神圣动物生成率提高 92%', 'region': {'x': 630, 'y': 350, 'width': 220, 'height': 24}},
                    {'text': '物品数量提高 48%', 'region': {'x': 650, 'y': 380, 'width': 180, 'height': 24}},
                ],
                'currencies': [{'key': 'vaal', 'name': '瓦尔宝珠', 'confidence': 0.96, 'center': {'x': 720, 'y': 450}, 'region': {'x': 700, 'y': 430, 'width': 40, 'height': 40}}],
                'currencyKeys': ['vaal'], 'metrics': {},
            }
        return {
            'found': True, 'cardRegion': {'x': 600, 'y': 300, 'width': 300, 'height': 120},
            'bodyRegion': {'x': 600, 'y': 340, 'width': 300, 'height': 80},
            'rarity': 'rare', 'unidentified': False, 'corrupted': True,
            'titleLines': [], 'guardLines': [], 'statusLines': ['已腐化'],
            'affixLines': ['额外包含 1 个装备物品'],
            'affixLineItems': [{'text': '额外包含 1 个装备物品', 'region': {'x': 630, 'y': 350, 'width': 220, 'height': 24}}],
            'currencies': [], 'currencyKeys': [], 'metrics': {},
        }
    mmr.analyze_mechanic_frame = mock_vaal_brick
    sess_v = mmr.MapMechanicRollerSession(
        {'preset': preset_vaal, 'playSoundOnStop': False, 'operation_delay_ms': 1, 'afterClickDelayMs': 80, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev_name, **kw: None,
        foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: (700, 360),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: True,
        frame_capturer=lambda rect, grabber=None: dummy,
    )
    sess_v._interruptible_sleep = lambda _s: (True, None, None)
    res_v = sess_v.run_roll()
    assert res_v['stopCode'] == 'matched' and res_v['matchedScreenRegions'] == [], res_v
finally:
    mmr.analyze_mechanic_frame = orig_analyze

print('PY_MATCHED_REGIONS_OK')
`
  const output = execFileSync(PYTHON_EXE, ['-c', pythonMatchedRegionsCheck], { encoding: 'utf8', timeout: 25000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_MATCHED_REGIONS_OK')
})

test('冷启动 starting 横幅（热启动不重复闪）、零 UAC 安全 prewarm() 门控与 IPC 策略放行', async () => {
  // 1. serverIpcPolicy 放行 combat-prewarm-mechanic-roller
  assert.equal(serverChannelFailure(serverContext('international'), 'combat-prewarm-mechanic-roller', false), null)
  assert.equal(serverChannelFailure(serverContext('cn'), 'combat-prewarm-mechanic-roller', false), null)

  // 2. buildMechanicFeedbackBanner 构造 starting 横幅
  const startingBanner = buildMechanicFeedbackBanner({ event: 'starting', emergencyStopShortcut: 'F8' })
  assert.equal(startingBanner.tone, 'starting')
  assert.equal(startingBanner.badge, '初始化中')
  assert.match(startingBanner.title, /F8/)
  assert.ok(startingBanner.durationMs >= 20000)

  // 3. prewarm() 零 UAC 门控：需提权且未连接时绝不触发 ensureWorker；已连接或普通权限时正常预热
  let spawnCount = 0
  let primeCount = 0
  const makeFakeChild = () => {
    const c = new EventEmitter()
    c.pid = 9100 + spawnCount
    c.killed = false
    c.exitCode = null
    c.stdin = new PassThrough()
    c.stdout = new PassThrough()
    c.stderr = new PassThrough()
    c.kill = () => { c.killed = true; c.exitCode = 0; c.emit('close', 0) }
    setTimeout(() => c.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 5)
    return c
  }

  // 3-0. 分层预热：prewarm({ primeOverlay: true, prewarmWorker: false }) 仅预挂载浮窗，绝不检查 UAC 或拉起 worker
  {
    spawnCount = 0
    primeCount = 0
    let uacProbeCount = 0
    const mgr = new MapMechanicRollerManager({
      python: { detectPythonPath: () => 'fake-python.exe' },
      feedbackOverlay: { prime: () => { primeCount += 1 }, showForStatus: () => {}, clearHighlights: () => {} },
      elevatedAutomation: {
        hasActiveConnection: () => false,
        shouldUseElevatedHost: async () => { uacProbeCount += 1; return false }
      },
      platform: 'win32',
      resolveScriptPath: () => 'fake_script.py',
      spawnOperation: () => { spawnCount += 1; return makeFakeChild() },
      stopProcess: async () => true
    })
    const res = await mgr.prewarm({ primeOverlay: true, prewarmWorker: false })
    assert.deepEqual(res, { success: true, prewarmed: false, overlayPrimed: true })
    assert.equal(primeCount, 1, '启动期仅应预挂载零鼠标钩子状态浮窗')
    assert.equal(uacProbeCount, 0, 'prewarmWorker=false 不应触发 UAC 探测')
    assert.equal(spawnCount, 0, 'prewarmWorker=false 绝不能拉起 Python worker')
  }

  // 3a. prewarmWorker=true 时受零 UAC 门控：需提权且未连接时绝不走提权 spawnOperation（零 UAC），
  // 改以普通权限 fallbackSpawn 启动只读常驻预热 Worker 维持后台 watch
  {
    spawnCount = 0
    let fallbackSpawnCount = 0
    primeCount = 0
    const mgr = new MapMechanicRollerManager({
      python: { detectPythonPath: () => 'fake-python.exe' },
      feedbackOverlay: { prime: () => { primeCount += 1 }, showForStatus: () => {}, clearHighlights: () => {} },
      elevatedAutomation: {
        hasActiveConnection: () => false,
        shouldUseElevatedHost: async () => true
      },
      platform: 'win32',
      resolveScriptPath: () => 'fake_script.py',
      spawnOperation: () => { spawnCount += 1; return makeFakeChild() },
      fallbackSpawn: () => { fallbackSpawnCount += 1; return makeFakeChild() },
      stopProcess: async () => true
    })
    const res = await mgr.prewarm({ primeOverlay: true, prewarmWorker: true })
    assert.equal(res.success, true)
    assert.equal(res.prewarmed, true)
    assert.equal(res.readOnlyWatch, true)
    assert.equal(primeCount, 1, '即使走只读预热也应提前 prime 状态浮窗')
    assert.equal(spawnCount, 0, '需 UAC 提权时绝不能静默调用提权 spawnOperation 弹 UAC')
    assert.equal(fallbackSpawnCount, 1, '应通过零 UAC fallbackSpawn 启动只读常驻 watch Worker')
    assert.equal(mgr.worker.isRemoteElevated, false)
    await mgr.cleanup()
  }

  // 3b. 游戏确认普通权限 (shouldUseElevatedHost === false) 且 prewarmWorker=true -> 安全后台预热 worker
  {
    spawnCount = 0
    primeCount = 0
    const overlayPayloads = []
    let clearHighlightsCount = 0
    const fakeChild = makeFakeChild()
    fakeChild.stdin.on('data', chunk => {
      for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) {
        const msg = JSON.parse(line)
        if (msg.cmd === 'roll') {
          fakeChild.stdout.write(`EVENT ${JSON.stringify({ event: 'started', maxOperations: 50 })}\n`)
        }
      }
    })
    const mgr = new MapMechanicRollerManager({
      python: { detectPythonPath: () => 'fake-python.exe' },
      feedbackOverlay: {
        prime: () => { primeCount += 1 },
        showForStatus: payload => overlayPayloads.push(payload),
        clearHighlights: () => { clearHighlightsCount += 1 }
      },
      elevatedAutomation: {
        hasActiveConnection: () => false,
        shouldUseElevatedHost: async () => false
      },
      platform: 'win32',
      resolveScriptPath: () => 'fake_script.py',
      spawnOperation: () => { spawnCount += 1; return fakeChild },
      stopProcess: async () => { fakeChild.kill(); return true }
    })

    const preRes = await mgr.prewarm({ primeOverlay: true, prewarmWorker: true })
    assert.equal(preRes.success, true)
    assert.equal(preRes.prewarmed, true)
    assert.equal(spawnCount, 1)
    assert.equal(mgr.getStatus().workerReady, true)

    // 热启动：worker 已就绪 -> 不向浮窗发送 starting 横幅（避免闪两下），但清理旧高亮框，随后直接发 started
    const warmStart = await mgr.start({ config: createDefaultMechanicRollerConfig('cn') })
    assert.equal(warmStart.success, true)
    assert.equal(clearHighlightsCount, 1)
    assert.equal(overlayPayloads.some(p => p.event === 'starting'), false, '热启动不应闪 starting 横幅')
    assert.equal(overlayPayloads.some(p => p.event === 'started'), true)
    await mgr.cleanup()
  }

  // 3b-2. controller 初始化默认仅预挂载浮窗 (prewarmWorker: false)，切入玩法洗词 Tab 时透传 prewarmWorker: true
  {
    setActivePinia(createPinia())
    const store = useMapMechanicRollerStore()
    const prewarmCalls = []
    const controller = createMapMechanicRollerController({
      combatApi: {
        onMechanicRollerStatus: () => () => {},
        getMechanicRollerStatus: async () => null,
        prewarmMechanicRoller: async options => {
          prewarmCalls.push(options)
          return { success: true, prewarmed: false, overlayPrimed: true }
        }
      },
      getStore: () => store,
      getSettings: () => ({})
    })
    await controller.initMapMechanicRoller()
    assert.deepEqual(prewarmCalls[0], { primeOverlay: true, prewarmWorker: false })
    await controller.prewarmMapMechanicRoller({ primeOverlay: true, prewarmWorker: true })
    assert.deepEqual(prewarmCalls[1], { primeOverlay: true, prewarmWorker: true })
    controller.disposeMapMechanicRoller()
  }

  // 3c. 冷启动：worker 未就绪 -> 立即向浮窗发送 starting(coldStart=true) 横幅
  {
    const overlayPayloads = []
    const coldChild = new EventEmitter()
    coldChild.pid = 9201
    coldChild.killed = false
    coldChild.exitCode = null
    coldChild.stdin = new PassThrough()
    coldChild.stdout = new PassThrough()
    coldChild.stderr = new PassThrough()
    coldChild.kill = () => { coldChild.killed = true; coldChild.exitCode = 0; coldChild.emit('close', 0) }
    const mgr = new MapMechanicRollerManager({
      python: { detectPythonPath: () => 'fake-python.exe' },
      feedbackOverlay: {
        prime: () => {},
        showForStatus: payload => overlayPayloads.push(payload),
        clearHighlights: () => {}
      },
      resolveScriptPath: () => 'fake_script.py',
      spawnOperation: () => coldChild,
      stopProcess: async () => { coldChild.kill(); return true }
    })

    const startPromise = mgr.start({ config: createDefaultMechanicRollerConfig('cn'), emergencyStopShortcut: 'Alt+9' })
    assert.equal(overlayPayloads.length, 1)
    assert.equal(overlayPayloads[0].event, 'starting')
    assert.equal(overlayPayloads[0].coldStart, true)
    assert.equal(overlayPayloads[0].emergencyStopShortcut, 'Alt+9')

    coldChild.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`)
    await startPromise
    await mgr.cleanup()
  }
})

test('达标屏幕原位词缀框选高亮、鼠标微颤防抖、移鼠立即消失及与顶栏横幅协同隐藏', () => {
  const createdWindows = []
  const timeouts = []
  const intervals = []
  let cursorPos = { x: 400, y: 400 }

  class FakeBrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.title = options.title || ''
      this.bounds = null
      this.shownInactive = 0
      this.hidden = 0
      this.closed = false
      this.ignoreMouseCalls = []
      this.boundsHistory = []
      this.sentMessages = []
      this.webContents = new EventEmitter()
      this.webContents.isLoadingMainFrame = () => false
      this.webContents.send = (channel, payload) => this.sentMessages.push({ channel, payload })
      createdWindows.push(this)
    }
    setTitle(t) { this.title = t }
    setAlwaysOnTop() {}
    setFocusable() {}
    setIgnoreMouseEvents(ignore, opts) { this.ignoreMouseCalls.push([ignore, opts]) }
    setContentProtection() {}
    loadURL() {}
    loadFile() {}
    setBounds(b) { this.bounds = b; this.boundsHistory.push(b) }
    showInactive() { this.shownInactive += 1 }
    hide() { this.hidden += 1 }
    isDestroyed() { return this.closed }
    close() { this.closed = true; this.emit('closed') }
  }

  // 模拟 125% DPI 缩放 (2560x1440 物理 -> 2048x1152 DIP)
  const fakeScreen = {
    screenToDipRect: (_win, rect) => ({
      x: Math.round(rect.x / 1.25),
      y: Math.round(rect.y / 1.25),
      width: Math.round(rect.width / 1.25),
      height: Math.round(rect.height / 1.25)
    }),
    getCursorScreenPoint: () => ({ ...cursorPos }),
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 2048, height: 1112 } })
  }

  const gameBounds = { left: 0, top: 0, right: 2560, bottom: 1440 }
  const matchedRegions = [
    { left: 1000, top: 500, width: 250, height: 25, text: '神圣动物生成率提高 92%', keyword: '神圣动物生成率提高' },
    { left: 1025, top: 540, width: 200, height: 25, text: '物品数量提高 48%', keyword: '物品数量提高' }
  ]

  // 验证物理坐标 -> DIP 换算与联合窗口布局
  const dipRegions = convertMatchedScreenRegionsToDip(matchedRegions, fakeScreen, 'win32')
  assert.equal(dipRegions.length, 2)
  assert.equal(dipRegions[0].x, 800 - 8)
  assert.equal(dipRegions[0].y, 400 - 4)
  const layout = computeMechanicOverlayLayout(gameBounds, matchedRegions, fakeScreen, 'win32')
  assert.equal(layout.highlightBoxes.length, 2)
  assert.ok(layout.bounds.height > 400, '含高亮框时窗口应覆盖顶栏与命中词缀并集区域')

  const overlay = new MechanicFeedbackOverlayManager({
    BrowserWindowClass: FakeBrowserWindow,
    screenApi: fakeScreen,
    resolveGameBounds: () => gameBounds,
    platform: 'win32',
    setTimeoutFn: (fn, ms) => {
      const h = { fn, ms, cleared: false, unref() {} }
      timeouts.push(h)
      return h
    },
    clearTimeoutFn: h => { if (h) h.cleared = true },
    setIntervalFn: (fn, ms) => {
      const h = { fn, ms, cleared: false, unref() {} }
      intervals.push(h)
      return h
    },
    clearIntervalFn: h => { if (h) h.cleared = true }
  })

  // 场景 A：4.5s 横幅先结束（高亮框保持可见，窗口自动收缩为紧凑高亮区） -> 光标微颤 3px 不消失 -> 移动 >=14px 瞬间 hide()
  overlay.prime()
  const win = createdWindows[0]
  assert.deepEqual(win.ignoreMouseCalls[0], [true, { forward: false }], 'MechanicFeedbackOverlayManager.prime() 必须关闭鼠标转发避免 WH_MOUSE_LL')
  overlay.markRendererReady(win.webContents)

  overlay.showForStatus({
    event: 'stopped',
    lastStopCode: 'matched',
    lastStopReason: '已命中双核',
    operations: 6,
    windowBounds: gameBounds,
    matchedScreenRegions: matchedRegions
  })

  const firstPayload = win.sentMessages.at(-1).payload
  assert.equal(firstPayload.bannerVisible, true)
  assert.equal(firstPayload.highlightsVisible, true)
  assert.equal(firstPayload.highlightBoxes.length, 2)
  const initialBounds = { ...win.bounds }
  const initialAbsBoxes = firstPayload.highlightBoxes.map(b => ({
    absX: initialBounds.x + b.x,
    absY: initialBounds.y + b.y,
    width: b.width,
    height: b.height
  }))
  assert.ok(initialBounds.height > 400, '横幅+高亮并存时窗口覆盖顶部横幅到高亮区')
  assert.equal(timeouts.length, 2, '应注册 4500ms 横幅定时器 + 80ms 光标基准稳定定时器')
  assert.equal(intervals.length, 1, '应启动 50ms 光标轮询定时器')

  // 80ms 内程序停泊尾波移动不误触（锚点会在 80ms 时重新采样）
  cursorPos = { x: 460, y: 400 }
  intervals[0].fn()
  assert.equal(win.hidden, 0)
  // 触发 80ms 稳定采样（此时新基准点为 460, 400）
  timeouts[1].fn()

  // 4.5s 顶部横幅倒计时到期：仅隐藏横幅，窗口不 hide，并立即收缩为紧凑高亮区且局部坐标换算零偏差！
  timeouts[0].fn()
  assert.equal(win.hidden, 0, '高亮框仍在展示时，横幅到期绝不能提前隐藏窗口')
  const afterBannerPayload = win.sentMessages.at(-1).payload
  assert.equal(afterBannerPayload.bannerVisible, false)
  assert.equal(afterBannerPayload.highlightsVisible, true)
  assert.deepEqual(win.bounds, { x: 768, y: 372, width: 312, height: 108 }, '横幅淡出后应收缩为仅包裹高亮框与角标外边距的紧凑矩形')
  assert.deepEqual(afterBannerPayload.bounds, win.bounds)
  assert.ok(
    win.bounds.width * win.bounds.height < initialBounds.width * initialBounds.height * 0.25,
    '收缩后透明合成面积应显著小于原大矩形'
  )
  assert.deepEqual(
    afterBannerPayload.highlightBoxes.map(b => ({
      absX: win.bounds.x + b.x,
      absY: win.bounds.y + b.y,
      width: b.width,
      height: b.height
    })),
    initialAbsBoxes,
    '收缩后每个高亮框相对新窗口的局部坐标换算必须与原屏幕绝对 DIP 坐标完全一致'
  )
  assert.equal(afterBannerPayload.highlightBoxes[0].x, 24)
  assert.equal(afterBannerPayload.highlightBoxes[0].y, 24)
  assert.equal(afterBannerPayload.highlightBoxes[1].x, 44)
  assert.equal(afterBannerPayload.highlightBoxes[1].y, 56)

  // 光标静止微颤 3px -> 防抖过滤不消失
  cursorPos = { x: 463, y: 400 }
  intervals[0].fn()
  assert.equal(win.hidden, 0)

  // 用户手动移动鼠标 16px (>= 14 DIP px) -> 高亮框熄灭且窗口立刻 hide()！
  cursorPos = { x: 476, y: 400 }
  intervals[0].fn()
  assert.equal(win.hidden, 1, '横幅已结束且用户移鼠后应立刻隐藏窗口')
  assert.equal(intervals[0].cleared, true, '消失后必须清理光标轮询定时器')

  // 场景 B：用户 1s 内先移动鼠标 -> 词缀高亮框立刻熄灭并缩回顶栏尺寸，横幅播完 4.5s 后再 hide()
  timeouts.length = 0
  intervals.length = 0
  cursorPos = { x: 500, y: 500 }
  overlay.showForStatus({
    event: 'stopped',
    lastStopCode: 'matched',
    lastStopReason: '已命中单核',
    operations: 2,
    windowBounds: gameBounds,
    matchedScreenRegions: [matchedRegions[0]]
  })
  timeouts[1].fn() // 80ms anchor settled at (500, 500)
  cursorPos = { x: 520, y: 500 } // move 20px while banner still showing
  intervals[0].fn()
  assert.equal(win.hidden, 1, '横幅仍在播放，不应提前 hide 窗口')
  const afterMovePayload = win.sentMessages.at(-1).payload
  assert.equal(afterMovePayload.bannerVisible, true)
  assert.equal(afterMovePayload.highlightsVisible, false)
  assert.deepEqual(afterMovePayload.highlightBoxes, [])
  assert.equal(win.bounds.height, 82, '高亮框熄灭后应缩回顶部紧凑横幅窗口尺寸')

  // 横幅到期后正常 hide
  timeouts[0].fn()
  assert.equal(win.hidden, 2)

  // 场景 C：游戏切到后台失焦 -> 立即清除残留高亮框
  timeouts.length = 0
  intervals.length = 0
  cursorPos = { x: 500, y: 500 }
  overlay.showForStatus({
    event: 'stopped',
    lastStopCode: 'matched',
    lastStopReason: '已命中',
    operations: 1,
    windowBounds: gameBounds,
    matchedScreenRegions: [matchedRegions[0]]
  })
  overlay.setGameForeground(false)
  assert.equal(win.sentMessages.at(-1).payload.highlightsVisible, false)
  assert.equal(intervals[0].cleared, true)

  overlay.close()
})

test('ONNX 线程数收敛、预热阶段降权并在 ready 前恢复正常优先级及移除高亮无限重绘动画', () => {
  const viewSource = fs.readFileSync(
    path.join(ROOT, 'src/domains/combat/MechanicFeedbackOverlayView.vue'),
    'utf8'
  )
  assert.doesNotMatch(viewSource, /highlight-pulse/, '高亮框不得包含无限循环重绘动画 highlight-pulse')
  assert.match(viewSource, /highlight-pop\s+0\.18s/, '应保留 0.18s 入场过渡')

  const pythonPriorityAndThreadsCheck = `
import io, os, sys
from unittest.mock import patch
sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts').replace(/\\/g, '\\\\')}')
import map_mechanic_vision as v
import map_mechanic_roller as mmr

# 1. 验证默认线程数收敛为 min(4, max(2, cpu // 4))
captured_params = []
class FakeRapidOCR:
    def __init__(self, params=None):
        captured_params.append(params or {})

with patch('rapidocr.RapidOCR', FakeRapidOCR):
    for cpu_cnt, expected in [(4, 2), (8, 2), (12, 3), (16, 4), (20, 4), (32, 4)]:
        v._OCR_ENGINE = None
        captured_params.clear()
        with patch.object(os, 'cpu_count', return_value=cpu_cnt):
            v.get_ocr_engine()
        assert captured_params[0]['EngineConfig.onnxruntime.intra_op_num_threads'] == expected, (cpu_cnt, captured_params)
v._OCR_ENGINE = None

# 2. 验证 worker 预热期间调用 BELOW_NORMAL 降权并在 ready 前恢复 NORMAL
events = []
class DummyWatchdog:
    def __init__(self, **kw): pass
    def start(self): return self
    def stop(self): pass

def fake_set_prio(prio):
    events.append(('prio', prio))
    return True

with patch.object(mmr, 'ParentWatchdog', DummyWatchdog), \\
     patch.object(mmr, '_set_windows_process_priority', side_effect=fake_set_prio), \\
     patch.object(mmr, 'load_currency_templates', side_effect=lambda: events.append(('load',))), \\
     patch.object(mmr, 'get_ocr_engine', side_effect=lambda: (events.append(('engine',)), object())[1]), \\
     patch.object(mmr, 'warmup_ocr_engine', side_effect=lambda _e: events.append(('warmup',))), \\
     patch.object(mmr, 'emit', side_effect=lambda ev, **kw: events.append(('emit', ev))), \\
     patch.object(sys, 'stdin', io.StringIO('{"cmd":"shutdown"}\\n')):
    rc = mmr.run_worker_loop()
assert rc == 0
assert events == [
    ('prio', 0x00004000),
    ('load',),
    ('engine',),
    ('warmup',),
    ('prio', 0x00000020),
    ('emit', 'ready'),
], events

# 3. Windows 64 位下实跑 _set_windows_process_priority，断言真实切换至 0x4000 并恢复 0x20
if sys.platform == 'win32':
    api = mmr.get_win32_api()
    assert api is not None
    handle = api.kernel32.GetCurrentProcess()
    orig_prio = api.kernel32.GetPriorityClass(handle)
    assert orig_prio != 0, f'GetPriorityClass 应返回有效优先级类，实际 {orig_prio}'
    try:
        ok_low = mmr._set_windows_process_priority(0x00004000)
        assert ok_low is True, '64 位 Windows 下 SetPriorityClass(BELOW_NORMAL) 必须返回 True'
        assert api.kernel32.GetPriorityClass(handle) == 0x00004000, (
            hex(api.kernel32.GetPriorityClass(handle))
        )
        ok_norm = mmr._set_windows_process_priority(0x00000020)
        assert ok_norm is True, '64 位 Windows 下 SetPriorityClass(NORMAL) 必须返回 True'
        assert api.kernel32.GetPriorityClass(handle) == 0x00000020, (
            hex(api.kernel32.GetPriorityClass(handle))
        )
    finally:
        mmr._set_windows_process_priority(orig_prio)

print('PY_PRIORITY_AND_THREADS_OK')
`
  const output = execFileSync(PYTHON_EXE, ['-c', pythonPriorityAndThreadsCheck], { encoding: 'utf8', timeout: 25000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_PRIORITY_AND_THREADS_OK')
})

test('玩法洗词 enabled 默认关闭与向后兼容、常驻开启/关闭销毁进程、热键门禁与 Tab 同步契约', async () => {
  // 1. 默认关闭与旧数据归一化兼容
  const defaults = createDefaultMechanicRollerConfig('cn')
  assert.equal(defaults.enabled, false)
  assert.equal(normalizeMechanicRollerConfig({}).enabled, false)
  assert.equal(normalizeMechanicRollerConfig({ enabled: true }).enabled, true)

  // 2. MapMechanicRollerManager: warming -> ready 推送、单次 stop 保持常驻、shutdown 终止进程并广播
  const makeLifecycleFakeChild = () => {
    const child = new EventEmitter()
    child.pid = 77889
    child.killed = false
    child.exitCode = null
    child.commands = []
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.stdin = {
      destroyed: false,
      write(chunk) {
        for (const line of String(chunk || '').split(/\r?\n/).filter(Boolean)) {
          try { child.commands.push(JSON.parse(line)) } catch { /* ignore */ }
        }
        return true
      }
    }
    child.emitLine = payload => child.stdout.emit('data', `EVENT ${JSON.stringify(payload)}\n`)
    child.kill = () => {
      if (child.killed) return
      child.killed = true
      child.exitCode = 0
      child.emit('close', 0)
    }
    return child
  }
  {
    const emitted = []
    let hideCalls = 0
    let killCalls = 0
    let currentChild = null
    const manager = new MapMechanicRollerManager({
      python: { detectPythonPath: () => 'fake-python.exe' },
      resolveScriptPath: () => 'fake-script.py',
      feedbackOverlay: {
        prime() {},
        showForStatus() {},
        clearHighlights() {},
        hide() { hideCalls += 1 },
        close() {}
      },
      elevatedAutomation: () => ({
        hasActiveConnection: () => false,
        shouldUseElevatedHost: async () => false
      }),
      onStatus: payload => emitted.push(payload),
      spawnOperation: () => {
        const child = makeLifecycleFakeChild()
        currentChild = child
        setImmediate(() => {
          child.emitLine({ event: 'ready' })
        })
        return child
      },
      stopProcess: async child => {
        killCalls += 1
        child.kill()
        return true
      }
    })

    const prewarmRes = await manager.prewarm({ primeOverlay: true, prewarmWorker: true })
    assert.equal(prewarmRes.success, true)
    assert.equal(prewarmRes.prewarmed, true)
    assert.equal(manager.getStatus().workerReady, true)
    assert.equal(manager.getStatus().workerWarming, false)
    assert.ok(emitted.some(item => item.event === 'warming'))
    assert.ok(emitted.some(item => item.event === 'ready' && item.workerReady === true))

    // 单次停止洗词（空闲态或运行后）保持常驻 worker 存活
    await manager.stop('user')
    assert.equal(manager.getStatus().workerReady, true)
    assert.equal(currentChild.killed, false)

    // 关闭玩法洗词功能：发送 shutdown、隐藏浮窗、终止进程并推送 workerReady=false
    const shutdownRes = await manager.shutdown()
    assert.equal(shutdownRes.success, true)
    assert.equal(shutdownRes.status.workerReady, false)
    assert.equal(shutdownRes.status.processId, null)
    assert.equal(hideCalls, 1)
    assert.ok(currentChild.commands.some(cmd => cmd.cmd === 'shutdown'))
    assert.ok(killCalls >= 1 || currentChild.killed)
    assert.ok(emitted.some(item => item.event === 'shutdown' && item.workerReady === false && item.processId === null))
  }

  // 3. 空闲态 worker 异常退出时，主进程应推送 worker_exited + workerReady=false
  {
    const emitted = []
    let childRef = null
    const manager = new MapMechanicRollerManager({
      python: { detectPythonPath: () => 'fake-python.exe' },
      resolveScriptPath: () => 'fake-script.py',
      elevatedAutomation: () => ({
        hasActiveConnection: () => false,
        shouldUseElevatedHost: async () => false
      }),
      onStatus: payload => emitted.push(payload),
      spawnOperation: () => {
        const child = makeLifecycleFakeChild()
        childRef = child
        setImmediate(() => child.emitLine({ event: 'ready' }))
        return child
      }
    })
    await manager.prewarm({ primeOverlay: false, prewarmWorker: true })
    assert.equal(manager.getStatus().workerReady, true)
    childRef.exitCode = 1
    childRef.emit('close', 1)
    assert.equal(manager.getStatus().workerReady, false)
    assert.ok(emitted.some(item => item.event === 'worker_exited' && item.workerReady === false))
  }

  // 4. controller 启停闭环：关闭拦截 start/toggle/probe、开启刷新热键并预热、关闭刷新热键并释放模型
  {
    setActivePinia(createPinia())
    const store = useMapMechanicRollerStore()
    store.setEnabled(false)
    const calls = []
    const toasts = []
    let shortcutSyncCount = 0
    const controller = createMapMechanicRollerController({
      combatApi: {
        onMechanicRollerStatus: () => () => {},
        getMechanicRollerStatus: async () => null,
        prewarmMechanicRoller: async options => {
          calls.push(['prewarm', options])
          return { success: true, prewarmed: Boolean(options?.prewarmWorker) }
        },
        shutdownMechanicRoller: async () => {
          calls.push(['shutdown'])
          return { success: true, status: { status: 'idle', running: false, workerReady: false, workerWarming: false, processId: null } }
        },
        startMechanicRoller: async () => {
          calls.push(['start'])
          return { success: true }
        },
        probeMechanicRoller: async () => {
          calls.push(['probe'])
          return { success: true }
        },
        stopMechanicRoller: async () => ({ success: true, stopped: true })
      },
      getStore: () => store,
      getSettings: () => ({ globalShortcuts: { end: 'Alt+3' } }),
      syncShortcuts: async () => { shortcutSyncCount += 1 },
      canUseGameInput: () => true,
      notifier: {
        success: msg => toasts.push(['success', msg]),
        warning: msg => toasts.push(['warning', msg]),
        info: msg => toasts.push(['info', msg]),
        error: msg => toasts.push(['error', msg])
      }
    })

    // 关闭态初始化不拉起 worker
    await controller.initMapMechanicRoller()
    assert.deepEqual(calls[0], ['prewarm', { primeOverlay: true, prewarmWorker: false }])

    // 关闭态拦截全部触发入口
    assert.equal(await controller.startMapMechanicRoller(), false)
    assert.equal(await controller.toggleMapMechanicRoller(), false)
    assert.equal(await controller.probeMapMechanicCard(), false)
    assert.equal(calls.some(entry => entry[0] === 'start' || entry[0] === 'probe'), false)
    assert.ok(toasts.some(([, msg]) => msg.includes('请先开启玩法洗词功能')))

    // 开启：持久化 enabled=true、同步快捷键、后台预热 worker
    assert.equal(await controller.setMapMechanicRollerEnabled(true), true)
    assert.equal(store.enabled, true)
    assert.equal(shortcutSyncCount, 1)
    assert.ok(calls.some(entry => entry[0] === 'prewarm' && entry[1]?.prewarmWorker === true))

    // 开启态再次初始化自动常驻预热 worker
    calls.length = 0
    await controller.initMapMechanicRoller()
    assert.deepEqual(calls[0], ['prewarm', { primeOverlay: true, prewarmWorker: true }])

    // 关闭：持久化 enabled=false、同步快捷键、调用 shutdownMechanicRoller 释放进程
    calls.length = 0
    assert.equal(await controller.setMapMechanicRollerEnabled(false), true)
    assert.equal(store.enabled, false)
    assert.equal(store.workerReady, false)
    assert.equal(shortcutSyncCount, 2)
    assert.ok(calls.some(entry => entry[0] === 'shutdown'))
  }

  // 5. 策略放行 shutdown 通道（国际服与切服时均可安全释放常驻模型）
  assert.equal(serverChannelFailure(serverContext('international'), 'combat-mechanic-roll-shutdown', false), null)
  assert.equal(serverChannelFailure(serverContext('cn'), 'combat-mechanic-roll-shutdown', true), null)

  // 6. 热键注销、Tab 仅开启态预热与 KeepAlive 同步契约
  const scriptServiceSrc = fs.readFileSync(path.join(ROOT, 'src/utils/scriptService.js'), 'utf8')
  const tabSrc = fs.readFileSync(path.join(ROOT, 'src/domains/combat/MapMechanicRollerTab.vue'), 'utf8')
  const combatViewSrc = fs.readFileSync(path.join(ROOT, 'src/domains/combat/CombatView.vue'), 'utf8')
  const featureRuntimeSrc = fs.readFileSync(path.join(ROOT, 'src/features/installFeatureRuntime.js'), 'utf8')

  assert.match(scriptServiceSrc, /if \(!useMapMechanicRollerStore\(\)\.config\.enabled\)[\s\S]*delete registeredShortcuts\.mechanicRollStart[\s\S]*delete registeredShortcuts\.mechanicRollProbe/)
  assert.match(tabSrc, /启用功能（模型常驻）/)
  assert.match(tabSrc, /if \(store\.enabled && props\.inputEnabled/)
  assert.doesNotMatch(tabSrc, /onMounted\(\(\) => \{\s*void prewarmMapMechanicRoller\(\{ primeOverlay: true, prewarmWorker: true \}\)/)
  assert.match(combatViewSrc, /onActivated\(\(\) => \{[\s\S]*syncActiveTabFromRoute\(\)/)
  assert.match(featureRuntimeSrc, /shutdownMapMechanicRoller\(\)/)
})

test('洗出后自动开启（autoTriggerOnMatch）：配置默认值、持久化、JS/Python 决策透传与完整 Body 点击安全闭环', t => {
  // 1. 默认预设、旧配置归一化与 Pinia Store 新建预设均为 false，开启后正确持久化
  const defaultCfg = createDefaultMechanicRollerConfig('cn')
  for (const preset of defaultCfg.presets) {
    assert.equal(preset.autoTriggerOnMatch, false)
  }
  const legacyNormalized = normalizeMechanicRollerConfig({
    presets: [
      {
        id: 'legacy-auto',
        name: '旧预设',
        strategy: 'chaos',
        targetGroups: [{ id: 'g1', name: 'G1', enabled: true, matchMode: 'all', rules: [{ enabled: true, keyword: '生成率提高', operator: '>=', value: 80 }] }]
      }
    ]
  })
  assert.equal(legacyNormalized.presets[0].autoTriggerOnMatch, false)

  const enabledNormalized = normalizeMechanicRollerConfig({
    presets: [{ ...legacyNormalized.presets[0], autoTriggerOnMatch: true }]
  })
  assert.equal(enabledNormalized.presets[0].autoTriggerOnMatch, true)

  const storageMap = new Map()
  const prevStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: key => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, value) => storageMap.set(key, String(value)),
    removeItem: key => storageMap.delete(key)
  }
  t.after(() => {
    if (prevStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prevStorage
  })
  setActivePinia(createPinia())
  const store = useMapMechanicRollerStore()
  const created = store.createPreset('自动开启测试方案')
  assert.equal(created.autoTriggerOnMatch, false)
  store.activePreset.autoTriggerOnMatch = true
  store.persist()
  const persisted = JSON.parse(storageMap.get(MAP_MECHANIC_ROLLER_STORAGE_KEY))
  const savedPreset = persisted.presets.find(item => item.id === created.id)
  assert.equal(savedPreset.autoTriggerOnMatch, true)

  // 2. JS 侧 decideMechanicNextAction 达标分支透传 autoTriggerOnMatch / autoTriggerBody 与缺收尾通货保护
  const basePreset = extra => ({
    strategy: 'chaos',
    smartAugment: true,
    applyRegalOnMatch: false,
    applyVaalOnMatch: false,
    autoTriggerOnMatch: false,
    targetGroups: [
      {
        id: 'g1',
        name: '高生成率',
        enabled: true,
        matchMode: 'all',
        rules: [{ enabled: true, keyword: '神圣动物生成率提高 #%', operator: '>=', value: 80 }]
      }
    ],
    blacklist: [],
    ...extra
  })
  const matchedObs = {
    found: true,
    rarity: 'rare',
    unidentified: false,
    corrupted: false,
    affixLines: ['神圣动物生成率提高 92%'],
    currencies: makeCurrencies('chaos')
  }
  const dOff = decideMechanicNextAction(matchedObs, basePreset({ autoTriggerOnMatch: false }))
  assert.equal(dOff.stopCode, 'matched')
  assert.equal(dOff.autoTriggerOnMatch, false)
  assert.equal(dOff.autoTriggerBody, false)

  const dOn = decideMechanicNextAction(matchedObs, basePreset({ autoTriggerOnMatch: true }))
  assert.equal(dOn.stopCode, 'matched')
  assert.equal(dOn.autoTriggerOnMatch, true)
  assert.equal(dOn.autoTriggerBody, true)

  const dMissingVaal = decideMechanicNextAction(
    matchedObs,
    basePreset({ applyVaalOnMatch: true, autoTriggerOnMatch: true })
  )
  assert.equal(dMissingVaal.stopCode, 'matched')
  assert.equal(dMissingVaal.autoTriggerOnMatch, true)
  assert.equal(dMissingVaal.autoTriggerBody, false)
  assert.match(dMissingVaal.reason, /未找到瓦尔宝珠/)
  assert.match(dMissingVaal.reason, /未自动开启/)

  const dVaalReady = decideMechanicNextAction(
    { ...matchedObs, currencies: makeCurrencies('chaos', 'vaal') },
    basePreset({ applyVaalOnMatch: true, autoTriggerOnMatch: true })
  )
  assert.equal(dVaalReady.action, 'click')
  assert.equal(dVaalReady.currency, 'vaal')
  assert.equal(dVaalReady.autoTriggerOnMatch, true)
  assert.equal(dVaalReady.autoTriggerBody, true)

  // 3. 前端 UI 契约：Tab 页开关与文案存在
  const tabSrc = readRepo('src/domains/combat/MapMechanicRollerTab.vue')
  assert.match(tabSrc, /activePreset\.autoTriggerOnMatch/)
  assert.match(tabSrc, /洗出后自动开启/)
  assert.match(tabSrc, /卡片正文（Body）区域/)

  // 4. Python 侧：坐标计算、直接达标、关闭对比、maxOperations 不拦截、瓦尔后达标/洗砖/缺瓦尔、富豪+瓦尔缺瓦尔、动画丢帧重试
  const pythonAutoTriggerCheck = `
import sys, threading
import numpy as np
sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts').replace(/\\/g, '\\\\')}')
import map_mechanic_vision as mmv
import map_mechanic_roller as mmr

bounds = {'left': 100, 'top': 40, 'right': 2020, 'bottom': 1120}
dummy = np.zeros((1080, 1920, 3), dtype=np.uint8)

# 4.1 compute_body_trigger_point 精准落在 bodyRegion 中心偏中上，避开顶栏与底部通货栏，且无 bodyRegion 时回退 cardRegion
pt_body = mmr.compute_body_trigger_point(
    {
        'bodyRegion': {'x': 600, 'y': 340, 'width': 300, 'height': 100},
        'cardRegion': {'x': 600, 'y': 300, 'width': 300, 'height': 140},
    },
    bounds,
)
# x = 100 + 600 + 150 = 850, y = 40 + 340 + 45 = 425
assert pt_body == (850, 425), pt_body

pt_small_body = mmr.compute_body_trigger_point(
    {'bodyRegion': {'x': 600, 'y': 340, 'width': 200, 'height': 10}},
    bounds,
)
# height=10 -> clamped to [344, 346], 340 + 4.5 = 344.5 -> 384/385
assert 384 <= pt_small_body[1] <= 386, pt_small_body

pt_fallback = mmr.compute_body_trigger_point(
    {'cardRegion': {'x': 600, 'y': 300, 'width': 300, 'height': 100}},
    bounds,
)
# x = 100 + 600 + 150 = 850, y = 40 + 300 + 58 = 398
assert pt_fallback == (850, 398), pt_fallback

# _compact_observation_for_event 保留 bodyRegion
compact_obs = mmr._compact_observation_for_event({
    'found': True,
    'rarity': 'rare',
    'cardRegion': {'x': 600, 'y': 300, 'width': 300, 'height': 120},
    'bodyRegion': {'x': 600, 'y': 340, 'width': 300, 'height': 80},
    'currencies': [],
})
assert compact_obs['bodyRegion'] == {'x': 600, 'y': 340, 'width': 300, 'height': 80}, compact_obs

def make_preset(**extra):
    return {
        'strategy': 'chaos',
        'smartAugment': True,
        'applyRegalOnMatch': False,
        'applyVaalOnMatch': False,
        'autoTriggerOnMatch': False,
        'targetGroups': [{
            'id': 'g1', 'name': '高生成率', 'enabled': True, 'matchMode': 'all',
            'rules': [{'enabled': True, 'keyword': '神圣动物生成率提高 #%', 'operator': '>=', 'value': 80}],
        }],
        'blacklist': [],
        **extra,
    }

def make_obs(rarity='rare', affixes=None, currencies=None, body=None, card=None, corrupted=False):
    affixes = affixes if affixes is not None else ['神圣动物生成率提高 92%']
    body = body or {'x': 600, 'y': 340, 'width': 300, 'height': 100}
    card = card or {'x': 600, 'y': 300, 'width': 300, 'height': 140}
    cur_list = []
    for idx, key in enumerate(currencies or []):
        cur_list.append({
            'key': key, 'name': mmv.CURRENCY_DISPLAY_NAMES.get(key, key), 'confidence': 0.96,
            'center': {'x': 660 + idx * 50, 'y': 470},
            'region': {'x': 640 + idx * 50, 'y': 450, 'width': 40, 'height': 40},
        })
    return {
        'found': True,
        'cardRegion': card,
        'bodyRegion': body,
        'rarity': rarity,
        'unidentified': False,
        'corrupted': corrupted,
        'titleLines': [],
        'guardLines': [],
        'statusLines': ['已腐化'] if corrupted else [],
        'affixLines': affixes,
        'affixLineItems': [
            {'text': line, 'region': {'x': body['x'] + 20, 'y': body['y'] + 10 + i * 28, 'width': 220, 'height': 24}}
            for i, line in enumerate(affixes)
        ],
        'currencies': cur_list,
        'currencyKeys': [c['key'] for c in cur_list],
        'metrics': {},
    }

def run_session(preset_cfg, frames, *, max_operations=100, stop_on_mouse_move=True):
    idx = {'n': 0}
    cursor = [700, 360]
    moves = []
    clicks = []
    events = []

    def mock_analyze(_f, anchor=None, engine=None, **_kw):
        i = min(idx['n'], len(frames) - 1)
        idx['n'] += 1
        return frames[i]

    def set_c(x, y):
        cursor[0], cursor[1] = x, y
        moves.append((x, y))
        return True

    def click_fn(_h, _r):
        clicks.append((cursor[0], cursor[1]))
        return True

    orig = mmr.analyze_mechanic_frame
    mmr.analyze_mechanic_frame = mock_analyze
    try:
        sess = mmr.MapMechanicRollerSession(
            {
                'preset': preset_cfg,
                'maxOperations': max_operations,
                'stopOnMouseMove': stop_on_mouse_move,
                'playSoundOnStop': False,
                'operation_delay_ms': 1,
                'afterClickDelayMs': 80,
                'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1},
            },
            stop_event=threading.Event(),
            engine=object(),
            emit_fn=lambda ev, **kw: events.append((ev, kw)),
            foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
            poe2_checker=lambda: (False, ''),
            cursor_getter=lambda: (cursor[0], cursor[1]),
            cursor_setter=set_c,
            click_sender=click_fn,
            frame_capturer=lambda rect, grabber=None: dummy,
        )
        sess._interruptible_sleep = lambda _s: (True, None, None)
        res = sess.run_roll()
        return res, moves, clicks, events, tuple(cursor)
    finally:
        mmr.analyze_mechanic_frame = orig

# 4.2 autoTriggerOnMatch=False 时达标绝不多点一次 Body，保留 matchedScreenRegions
res_off, moves_off, clicks_off, events_off, _ = run_session(
    make_preset(autoTriggerOnMatch=False),
    [make_obs(currencies=['chaos'])],
)
assert res_off['stopCode'] == 'matched', res_off
assert res_off['autoTriggered'] is False, res_off
assert clicks_off == [], f'关闭开关时绝不能点击 Body: {clicks_off}'
assert len(res_off['matchedScreenRegions']) == 1, res_off['matchedScreenRegions']
assert not any(ev == 'triggered' for ev, _ in events_off), events_off

# 4.3 autoTriggerOnMatch=True 直接达标：精准点击 bodyRegion、不甩回停泊点、清空残框、reason 含自动点击开启
res_on, moves_on, clicks_on, events_on, end_cursor_on = run_session(
    make_preset(autoTriggerOnMatch=True),
    [make_obs(currencies=['chaos'])],
)
assert res_on['stopCode'] == 'matched', res_on
assert res_on['autoTriggered'] is True, res_on
assert clicks_on == [(850, 425)], f'应精准点击 bodyRegion 中心偏上 (850, 425): {clicks_on}'
assert end_cursor_on == (850, 425), f'点击开启后光标应留在卡片正文处，绝不甩回停泊点: {end_cursor_on}'
assert moves_on == [(850, 425)], moves_on
assert res_on['matchedScreenRegions'] == [], f'自动点击开启后应清空 matchedScreenRegions: {res_on}'
assert '并已自动点击开启' in res_on['reason'], res_on['reason']
assert any(ev == 'triggered' and kw.get('point') == {'x': 850, 'y': 425} for ev, kw in events_on), events_on

# 4.4 达标触发不受 maxOperations 上限拦截（maxOperations=1：第 1 次混沌洗出目标后仍执行 Body 点击）
res_max, _m, clicks_max, _e, _c = run_session(
    make_preset(autoTriggerOnMatch=True),
    [
        make_obs(affixes=['额外包含 1 个装备物品'], currencies=['chaos']),
        make_obs(affixes=['神圣动物生成率提高 95%'], currencies=['chaos']),
    ],
    max_operations=1,
)
assert res_max['stopCode'] == 'matched' and res_max['autoTriggered'] is True, res_max
assert res_max['operations'] == 1, res_max
assert len(clicks_max) == 2 and clicks_max[1] == (850, 425), clicks_max

# 4.5 applyVaalOnMatch=True + autoTriggerOnMatch=True：瓦尔后仍达标 -> 用最新 bodyRegion 自动点击开启
res_vaal_ok, _m, clicks_vaal_ok, _e, end_cursor_vaal = run_session(
    make_preset(applyVaalOnMatch=True, autoTriggerOnMatch=True),
    [
        make_obs(
            affixes=['神圣动物生成率提高 92%'],
            currencies=['chaos', 'vaal'],
            body={'x': 600, 'y': 340, 'width': 300, 'height': 100},
        ),
        # 瓦尔后增加一行并使 bodyRegion 下移变高
        make_obs(
            affixes=['神圣动物生成率提高 92%', '额外包含 2 个通货物品'],
            currencies=[],
            corrupted=True,
            body={'x': 600, 'y': 360, 'width': 300, 'height': 120},
            card={'x': 600, 'y': 320, 'width': 300, 'height': 160},
        ),
    ],
)
# 最新 bodyRegion: x = 100 + 600 + 150 = 850, y = 40 + 360 + 120 * 0.45 = 454
assert res_vaal_ok['stopCode'] == 'matched' and res_vaal_ok['autoTriggered'] is True, res_vaal_ok
assert len(clicks_vaal_ok) == 2 and clicks_vaal_ok[1] == (850, 454), clicks_vaal_ok
assert end_cursor_vaal == (850, 454), end_cursor_vaal
assert res_vaal_ok['matchedScreenRegions'] == [], res_vaal_ok
assert '瓦尔宝珠' in res_vaal_ok['reason'] and '并已自动点击开启' in res_vaal_ok['reason'], res_vaal_ok['reason']

# 4.6 applyVaalOnMatch=True + autoTriggerOnMatch=True：瓦尔洗砖不再达标 -> 绝不自动点击 Body
res_vaal_brick, _m, clicks_vaal_brick, _e, _c = run_session(
    make_preset(applyVaalOnMatch=True, autoTriggerOnMatch=True),
    [
        make_obs(affixes=['神圣动物生成率提高 92%'], currencies=['chaos', 'vaal']),
        make_obs(affixes=['额外包含 1 个装备物品'], currencies=[], corrupted=True),
    ],
)
assert res_vaal_brick['stopCode'] == 'matched' and res_vaal_brick['autoTriggered'] is False, res_vaal_brick
assert len(clicks_vaal_brick) == 1, f'瓦尔洗砖后只应点过 1 次瓦尔，绝不能点击 Body: {clicks_vaal_brick}'
assert '瓦尔腐化后词条已变更，未自动开启' in res_vaal_brick['reason'], res_vaal_brick['reason']

# 4.7 applyVaalOnMatch=True + autoTriggerOnMatch=True 但缺少瓦尔宝珠 -> 安全拦截不自动开启并保留高亮框
res_no_vaal, _m, clicks_no_vaal, _e, _c = run_session(
    make_preset(applyVaalOnMatch=True, autoTriggerOnMatch=True),
    [make_obs(affixes=['神圣动物生成率提高 92%'], currencies=['chaos'])],
)
assert res_no_vaal['stopCode'] == 'matched' and res_no_vaal['autoTriggered'] is False, res_no_vaal
assert clicks_no_vaal == [], f'缺少瓦尔宝珠时绝不能自动开启: {clicks_no_vaal}'
assert len(res_no_vaal['matchedScreenRegions']) == 1, res_no_vaal['matchedScreenRegions']
assert '未找到瓦尔宝珠' in res_no_vaal['reason'] and '未自动开启' in res_no_vaal['reason'], res_no_vaal['reason']

# 4.8 改造洗同时开启富豪+瓦尔+自动开启：富豪后缺少瓦尔宝珠 -> 安全拦截不自动开启并保留高亮框
res_rv_no_vaal, _m, clicks_rv_no_vaal, _e, _c = run_session(
    make_preset(strategy='alteration', applyRegalOnMatch=True, applyVaalOnMatch=True, autoTriggerOnMatch=True),
    [
        make_obs(rarity='magic', affixes=['神圣动物生成率提高 92%'], currencies=['regal', 'vaal']),
        make_obs(rarity='rare', affixes=['神圣动物生成率提高 92%'], currencies=['chaos']),
    ],
)
assert res_rv_no_vaal['stopCode'] == 'matched' and res_rv_no_vaal['autoTriggered'] is False, res_rv_no_vaal
assert len(clicks_rv_no_vaal) == 1, clicks_rv_no_vaal
assert len(res_rv_no_vaal['matchedScreenRegions']) == 1, res_rv_no_vaal['matchedScreenRegions']
assert '未找到瓦尔宝珠，未自动开启' in res_rv_no_vaal['reason'], res_rv_no_vaal['reason']

# 4.9 收尾刷新首帧偶发未检出卡片 -> 重试 1 帧成功定位并开启；若连续两帧均未检出则不盲点并提示
res_retry_ok, _m, clicks_retry_ok, _e, _c = run_session(
    make_preset(strategy='alteration', applyRegalOnMatch=True, autoTriggerOnMatch=True),
    [
        make_obs(rarity='magic', affixes=['神圣动物生成率提高 92%'], currencies=['regal']),
        {'found': False, 'metrics': {}},
        make_obs(rarity='rare', affixes=['神圣动物生成率提高 92%'], currencies=[], body={'x': 600, 'y': 350, 'width': 300, 'height': 100}),
    ],
)
assert res_retry_ok['stopCode'] == 'matched' and res_retry_ok['autoTriggered'] is True, res_retry_ok
assert len(clicks_retry_ok) == 2 and clicks_retry_ok[1] == (850, 435), clicks_retry_ok

res_retry_miss, _m, clicks_retry_miss, _e, _c = run_session(
    make_preset(strategy='alteration', applyRegalOnMatch=True, autoTriggerOnMatch=True),
    [
        make_obs(rarity='magic', affixes=['神圣动物生成率提高 92%'], currencies=['regal']),
        {'found': False, 'metrics': {}},
        {'found': False, 'metrics': {}},
    ],
)
assert res_retry_miss['stopCode'] == 'matched' and res_retry_miss['autoTriggered'] is False, res_retry_miss
assert len(clicks_retry_miss) == 1, f'未定位到卡片正文时绝不盲点: {clicks_retry_miss}'
assert '未定位到卡片正文，未自动开启' in res_retry_miss['reason'], res_retry_miss['reason']

print('PY_AUTO_TRIGGER_TESTS_OK')
`
  const output = execFileSync(PYTHON_EXE, ['-c', pythonAutoTriggerCheck], { encoding: 'utf8', timeout: 25000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_AUTO_TRIGGER_TESTS_OK')
})

test('玩法洗词页面与帮助文档完整展示识别准确率优化设置提示', () => {
  const requiredSettings = [
    '在友军头上显示生命条',
    '在敌军头上显示生命条',
    '屏幕晃动',
    '镜头转动效果'
  ]

  const tabSrc = readRepo('src/domains/combat/MapMechanicRollerTab.vue')
  const usageIndex = tabSrc.indexOf('class="usage-strip"')
  const tipIndex = tabSrc.indexOf('class="accuracy-tip-strip"')
  const hotkeyIndex = tabSrc.indexOf('class="hotkey-form"')

  assert.ok(usageIndex >= 0, 'MapMechanicRollerTab.vue 应包含 .usage-strip')
  assert.ok(tipIndex > usageIndex, '.accuracy-tip-strip 应紧接在 .usage-strip 下方')
  assert.ok(hotkeyIndex > tipIndex, '.accuracy-tip-strip 应位于 .hotkey-form 上方')
  assert.match(tabSrc, /识别率优化提示/)

  for (const settingName of requiredSettings) {
    assert.ok(tabSrc.includes(settingName), `MapMechanicRollerTab.vue 缺少游戏设置提示原名：${settingName}`)
  }

  const helpSrc = readRepo('src/domains/help/helpContent.js')
  const combatHelpMatch = helpSrc.match(/moduleTopic\(\{\s*id:\s*'combat'[\s\S]*?\}\)/)
  assert.ok(combatHelpMatch, 'helpContent.js 应包含 combat 帮助主题')
  for (const settingName of requiredSettings) {
    assert.ok(combatHelpMatch[0].includes(settingName), `helpContent.js combat 主题缺少游戏设置提示原名：${settingName}`)
  }
})

test('JS 与 Python 双端中文量词（一个/一叠/两只）与英文单数冠词（a/an）# 模板等价匹配及 + 目标 快捷反查', () => {
  // 1. JS 侧中文量词归一化与防误伤边界
  assert.equal(normalizeChineseQuantifierNumbers('3 阶神圣动物掉落一个额外丝线'), '3 阶神圣动物掉落1个额外丝线')
  assert.equal(normalizeChineseQuantifierNumbers('3 阶神圣动物额外掉落一叠未知命运卡'), '3 阶神圣动物额外掉落1叠未知命运卡')
  assert.equal(normalizeChineseQuantifierNumbers('额外生成两只稀有 3 阶神圣动物'), '额外生成2只稀有 3 阶神圣动物')
  assert.equal(normalizeChineseQuantifierNumbers('被一大群怪物守护'), '被一大群怪物守护')
  assert.equal(normalizeChineseQuantifierNumbers('一般 唯一 同一 第一 一票否决'), '一般 唯一 同一 第一 一票否决')

  // 2. JS 侧 # 模板匹配与数值门槛边界（中/英 + 跨语言）
  const cnThreadLine = ['3 阶神圣动物掉落一个额外丝线']
  const cnThreadRule = '3 阶神圣动物掉落 # 个额外丝线'
  const hitNone = matchMechanicRule({ keyword: cnThreadRule, operator: 'none', value: 0 }, cnThreadLine)
  assert.equal(hitNone.matched, true)
  assert.equal(hitNone.matchLayer, 'exact_template')
  assert.deepEqual(hitNone.values, [1])

  assert.equal(matchMechanicRule({ keyword: cnThreadRule, operator: '>=', value: 1 }, cnThreadLine).matched, true)
  assert.equal(matchMechanicRule({ keyword: cnThreadRule, operator: '=', value: 1 }, cnThreadLine).matched, true)
  assert.equal(matchMechanicRule({ keyword: cnThreadRule, operator: '>=', value: 2 }, cnThreadLine).matched, false)

  // 其它量词与英文单数冠词（含动词三单 drops）
  const deckHit = matchMechanicRule(
    { keyword: '3 阶神圣动物额外掉落 # 叠未知命运卡', operator: '>=', value: 1 },
    ['3 阶神圣动物额外掉落一叠未知命运卡']
  )
  assert.equal(deckHit.matched, true)
  assert.deepEqual(deckHit.values, [1])

  const twoRareHit = matchMechanicRule(
    { keyword: '额外生成 # 只稀有 3 阶神圣动物', operator: '=', value: 2 },
    ['额外生成两只稀有 3 阶神圣动物']
  )
  assert.equal(twoRareHit.matched, true)
  assert.deepEqual(twoRareHit.values, [2])

  const enThreadRule = 'Tier 3 Sacred Fauna drop # additional Threads'
  for (const enLine of [
    'Tier 3 Sacred Fauna drop an additional Thread',
    'Tier 3 Sacred Fauna drops an additional Thread'
  ]) {
    const enHit = matchMechanicRule({ keyword: enThreadRule, operator: '=', value: 1 }, [enLine])
    assert.equal(enHit.matched, true, enLine)
    assert.equal(enHit.matchLayer, 'exact_template')
    assert.deepEqual(enHit.values, [1])
    assert.equal(matchMechanicRule({ keyword: enThreadRule, operator: '>=', value: 2 }, [enLine]).matched, false)
    // 跨语言：中文规则命中英文单数冠词
    const crossHit = matchMechanicRule({ keyword: cnThreadRule, operator: '>=', value: 1 }, [enLine])
    assert.equal(crossHit.matched, true)
    assert.deepEqual(crossHit.values, [1])
  }
  assert.equal(
    matchMechanicRule({ keyword: enThreadRule, operator: '>=', value: 1 }, cnThreadLine).matched,
    true
  )
  const exileHit = matchMechanicRule(
    { keyword: 'Guarded by # Rogue Exiles', operator: '=', value: 1 },
    ['Guarded by a Rogue Exile']
  )
  assert.equal(exileHit.matched, true)
  assert.deepEqual(exileHit.values, [1])

  // 无数值词条的英文冠词与纯阶数防误提取
  assert.deepEqual(extractNumericValues('Guarded by a stream of Monsters'), [])
  assert.deepEqual(extractNumericValues('Guarded by a pack of Magic Monsters'), [])
  assert.deepEqual(extractNumericValues('3 阶神圣动物掉落额外丝线'), [])
  assert.deepEqual(extractNumericValues('3 阶神圣动物掉落一个额外丝线'), [1])
  assert.deepEqual(extractNumericValues('Tier 3 Sacred Fauna drop an additional Thread'), [1])

  // 3. + 目标 快捷反查与关键词反查词库
  const cnCatalogHits = resolveCatalogEntriesForMechanicKeyword('3 阶神圣动物掉落一个额外丝线')
  assert.equal(cnCatalogHits.length, 1)
  assert.equal(cnCatalogHits[0].id, 'hr-t3-threads')

  const extractedCn = extractMechanicRuleFromOcrLine('3 阶神圣动物掉落一个额外丝线', { language: 'zh-CN' })
  assert.equal(extractedCn.matchedEntryId, 'hr-t3-threads')
  assert.equal(extractedCn.keyword, '3 阶神圣动物掉落 # 个额外丝线')
  assert.equal(extractedCn.operator, '>=')
  assert.equal(extractedCn.value, 1)

  const extractedEn = extractMechanicRuleFromOcrLine('Tier 3 Sacred Fauna drop an additional Thread', { language: 'en' })
  assert.equal(extractedEn.matchedEntryId, 'hr-t3-threads')
  assert.equal(extractedEn.keyword, 'Tier 3 Sacred Fauna drop # additional Threads')
  assert.equal(extractedEn.operator, '>=')
  assert.equal(extractedEn.value, 1)

  const presetObj = {
    targetGroups: [{ id: 'g1', name: '组合 1', enabled: true, matchMode: 'all', rules: [] }]
  }
  const appended = appendOcrLineToTargetGroup(presetObj, '3 阶神圣动物掉落一个额外丝线', { language: 'zh-CN' })
  assert.equal(appended.ok, true)
  assert.equal(presetObj.targetGroups[0].rules[0].keyword, '3 阶神圣动物掉落 # 个额外丝线')
  assert.equal(presetObj.targetGroups[0].rules[0].value, 1)

  // 4. Python 侧严格等价校验
  const pyQuantifierCheck = `
import sys
sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts').replace(/\\/g, '\\\\')}')
import map_mechanic_vision as v

assert v.normalize_chinese_quantifier_numbers('3 阶神圣动物掉落一个额外丝线') == '3 阶神圣动物掉落1个额外丝线'
assert v.normalize_chinese_quantifier_numbers('3 阶神圣动物额外掉落一叠未知命运卡') == '3 阶神圣动物额外掉落1叠未知命运卡'
assert v.normalize_chinese_quantifier_numbers('被一大群怪物守护') == '被一大群怪物守护'
assert v.normalize_chinese_quantifier_numbers('一般 唯一 同一 第一 一票否决') == '一般 唯一 同一 第一 一票否决'

cn_rule = '3 阶神圣动物掉落 # 个额外丝线'
en_rule = 'Tier 3 Sacred Fauna drop # additional Threads'
cn_line = ['3 阶神圣动物掉落一个额外丝线']

h0 = v.match_rule_against_lines({'keyword': cn_rule, 'operator': 'none', 'value': 0}, cn_line)
assert h0['matched'] is True and h0['matchLayer'] == 'exact_template' and h0['values'] == [1.0], h0
assert v.match_rule_against_lines({'keyword': cn_rule, 'operator': '>=', 'value': 1}, cn_line)['matched'] is True
assert v.match_rule_against_lines({'keyword': cn_rule, 'operator': '=', 'value': 1}, cn_line)['matched'] is True
assert v.match_rule_against_lines({'keyword': cn_rule, 'operator': '>=', 'value': 2}, cn_line)['matched'] is False

for en_line in ['Tier 3 Sacred Fauna drop an additional Thread', 'Tier 3 Sacred Fauna drops an additional Thread']:
    he = v.match_rule_against_lines({'keyword': en_rule, 'operator': '=', 'value': 1}, [en_line])
    assert he['matched'] is True and he['matchLayer'] == 'exact_template' and he['values'] == [1.0], (en_line, he)
    assert v.match_rule_against_lines({'keyword': en_rule, 'operator': '>=', 'value': 2}, [en_line])['matched'] is False
    hc = v.match_rule_against_lines({'keyword': cn_rule, 'operator': '>=', 'value': 1}, [en_line])
    assert hc['matched'] is True and hc['values'] == [1.0], hc

assert v.match_rule_against_lines({'keyword': 'Guarded by # Rogue Exiles', 'operator': '=', 'value': 1}, ['Guarded by a Rogue Exile'])['matched'] is True
assert v.extract_numbers('Guarded by a stream of Monsters') == []
assert v.extract_numbers('3 阶神圣动物掉落额外丝线') == []
assert v.extract_numbers('3 阶神圣动物掉落一个额外丝线') == [1.0]
assert v.extract_numbers('Tier 3 Sacred Fauna drop an additional Thread') == [1.0]

recs = v.resolve_catalog_records_for_keyword('3 阶神圣动物掉落一个额外丝线')
assert len(recs) == 1 and recs[0]['id'] == 'hr-t3-threads', recs

print('PY_QUANTIFIER_EQUIV_OK')
`
  const output = execFileSync(PYTHON_EXE, ['-c', pyQuantifierCheck], { encoding: 'utf8', timeout: 25000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_QUANTIFIER_EQUIV_OK')
})

test('Python 侧多色特殊词条（暗金/紫粉/深橙绯红/青色/亮白）首末行 RapidOCR 实跑与血条覆盖整行补认', () => {
  const pySpecialColorsAndRecheck = `
import sys
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts').replace(/\\/g, '\\\\')}')
import map_mechanic_vision as v

W, H = 1920, 1080
templates = {k: art for k, _n, art in v.load_currency_templates()}
engine = v.get_ocr_engine()
v.warmup_ocr_engine(engine)

def make_special_card(line_specs, currencies=('chaos', 'scouring'), cx=640, cy=330):
    # line_specs: list of (text, rgb_tuple)
    img = np.full((H, W, 3), (42, 46, 52), dtype=np.uint8)
    cw, hdr_h = 330, 52
    line_step = 24
    body_h = 22 + len(line_specs) * line_step + 14
    # 稀有双行标题栏 + 金黄雕花边 + 顶/底贯穿水平框线
    cv2.rectangle(img, (cx, cy), (cx + cw, cy + hdr_h), (24, 30, 36), -1)
    cv2.rectangle(img, (cx, cy), (cx + cw, cy + hdr_h), (72, 162, 210), 2)
    cv2.rectangle(img, (cx + 4, cy + 4), (cx + 34, cy + hdr_h - 4), (66, 152, 198), -1)
    cv2.rectangle(img, (cx + cw - 34, cy + 4), (cx + cw - 4, cy + hdr_h - 4), (66, 152, 198), -1)
    by1, by2 = cy + hdr_h, cy + hdr_h + body_h
    cv2.rectangle(img, (cx, by1), (cx + cw, by2), (10, 10, 10), -1)
    # 卡片底边框线
    cv2.rectangle(img, (cx, by2), (cx + cw, by2 + 2), (76, 128, 158), -1)

    pil_img = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(pil_img)
    font_title = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 18)
    font_body = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 16)
    draw.text((cx + 110, cy + 5), '多节 植株', font=font_title, fill=(255, 255, 119))
    draw.text((cx + 115, cy + 27), '野性根须', font=font_title, fill=(255, 255, 119))
    for idx, (txt, rgb) in enumerate(line_specs):
        draw.text((cx + 22, by1 + 14 + idx * line_step), txt, font=font_body, fill=rgb)
    img = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)

    # 下方通货托盘（混沌石 + 重铸石）
    icon_h = 38
    ty = by2 + 10
    start_x = cx + (cw - len(currencies) * 52) // 2
    for idx, key in enumerate(currencies):
        art = templates[key]
        iw = int(round(icon_h * art.shape[1] / art.shape[0]))
        scaled = cv2.resize(art, (iw, icon_h), interpolation=cv2.INTER_AREA)
        ix = start_x + idx * 52
        cv2.rectangle(img, (ix - 5, ty - 5), (ix + iw + 5, ty + icon_h + 5), (16, 16, 18), -1)
        alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
        roi = img[ty:ty+icon_h, ix:ix+iw].astype(np.float32)
        img[ty:ty+icon_h, ix:ix+iw] = np.uint8(scaled[:, :, :3] * alpha + roi * (1.0 - alpha))
    return img, by1, by2

special_cases = [
    ('gold', (178, 141, 76), '3 阶神圣动物掉落一个额外丝线'),
    ('purple', (220, 120, 215), '3 阶神圣动物掉落一个额外丝线'),
    ('red', (230, 88, 62), '3 阶神圣动物额外掉落一叠未知命运卡'),
    ('cyan', (95, 210, 215), '3 阶神圣动物掉落一个额外丝线'),
    ('white', (215, 215, 215), '3 阶神圣动物额外掉落一叠未知命运卡'),
]

# 1. 验证 5 种特殊颜色分别位于末行与首行时：均不漏行、不吞标题栏/通货托盘、不被误杀进 statusLines
for color_name, rgb, special_txt in special_cases:
    # 1a. 位于末行
    lines_bot = [
        ('神圣动物生成率提高 102%', (136, 136, 255)),
        ('额外生成 6 只稀有 3 阶神圣动物', (136, 136, 255)),
        (special_txt, rgb),
    ]
    img_bot, by1, by2 = make_special_card(lines_bot)
    obs_bot = v.analyze_mechanic_frame(img_bot, engine=engine, include_title_ocr=False)
    assert obs_bot['found'] is True, (color_name, 'bot')
    assert obs_bot['bodyRegion']['y'] >= by1 - 5 and obs_bot['bodyRegion']['y'] <= by1 + 8, (color_name, 'bot top', obs_bot['bodyRegion'], by1)
    assert obs_bot['bodyRegion']['y'] + obs_bot['bodyRegion']['height'] <= by2 + 10, (color_name, 'bot tray swallow', obs_bot['bodyRegion'], by2)
    assert 'chaos' in obs_bot['currencyKeys'] and 'scouring' in obs_bot['currencyKeys'], (color_name, 'bot cur', obs_bot['currencyKeys'])
    assert len(obs_bot['affixLines']) == 3, (color_name, 'bot affixes', obs_bot['affixLines'], obs_bot['statusLines'])
    assert any(('丝线' in l or '命运卡' in l) for l in obs_bot['affixLines']), (color_name, 'bot missing special', obs_bot['affixLines'])

    # 1b. 位于首行
    lines_top = [
        (special_txt, rgb),
        ('神圣动物生成率提高 102%', (136, 136, 255)),
        ('额外生成 6 只稀有 3 阶神圣动物', (136, 136, 255)),
    ]
    img_top, by1_t, by2_t = make_special_card(lines_top)
    obs_top = v.analyze_mechanic_frame(img_top, engine=engine, include_title_ocr=False)
    assert obs_top['found'] is True, (color_name, 'top')
    assert obs_top['bodyRegion']['y'] >= by1_t - 5 and obs_top['bodyRegion']['y'] <= by1_t + 8, (color_name, 'top cut', obs_top['bodyRegion'], by1_t)
    assert 'chaos' in obs_top['currencyKeys'] and 'scouring' in obs_top['currencyKeys'], (color_name, 'top cur', obs_top['currencyKeys'])
    assert len(obs_top['affixLines']) == 3, (color_name, 'top affixes', obs_top['affixLines'], obs_top['statusLines'])
    assert any(('丝线' in l or '命运卡' in l) for l in obs_top['affixLines']), (color_name, 'top missing special', obs_top['affixLines'])

# 2. 验证 _classify_line_color 准确区分 6 种字体颜色
for expected_col, rgb in [
    ('blue', (136, 136, 255)),
    ('gold', (178, 141, 76)),
    ('purple', (220, 120, 215)),
    ('cyan', (95, 210, 215)),
    ('white', (215, 215, 215)),
    ('red', (215, 52, 52)),
]:
    patch = np.full((24, 120, 3), (10, 10, 10), dtype=np.uint8)
    patch[8:14, 20:100] = (rgb[2], rgb[1], rgb[0])  # BGR
    assert v._classify_line_color(patch) == expected_col, (expected_col, v._classify_line_color(patch))

# 3. 验证 _build_healthbar_suppressed_body 保护紧邻绿血条的暗金/紫色词缀笔画不被 fringe 啃噬
bar_test = np.full((60, 240, 3), (10, 10, 10), dtype=np.uint8)
bar_test[20:26, 40:180] = (45, 205, 55)     # 绿血条 (BGR)
bar_test[26:32, 60:160] = (76, 141, 178)    # 紧贴血条下沿的暗金色文字笔画 (BGR)
bar_test[14:20, 60:160] = (215, 120, 220)   # 紧贴血条上沿的紫粉色文字笔画 (BGR)
has_bar, bar_mask, _ = v._detect_healthbar_intrusion(bar_test)
assert has_bar is True
cleaned = v._build_healthbar_suppressed_body(bar_test, bar_mask)
assert np.all(cleaned[26:32, 60:160] == (76, 141, 178)), '暗金文字紧邻绿血条不应被 fringe 啃噬'
assert np.all(cleaned[14:20, 60:160] == (215, 120, 220)), '紫粉文字紧邻绿血条不应被 fringe 啃噬'
assert int(np.count_nonzero(cleaned[21:25, 45:175, 1] > 40)) == 0, '绿血条本体应被压暗清除'

# 4. 验证 _recheck_bar_damaged_lines：血条横穿导致 clean_lines 整行消失后，从 raw_body_bgr 水平条带补认并合并回有效行
raw_body = np.full((110, 320, 3), (10, 10, 10), dtype=np.uint8)
pil_body = Image.fromarray(cv2.cvtColor(raw_body, cv2.COLOR_BGR2RGB))
draw_b = ImageDraw.Draw(pil_body)
font_b = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 16)
draw_b.text((16, 12), '神圣动物生成率提高 102%', font=font_b, fill=(136, 136, 255))
draw_b.text((16, 44), '3 阶神圣动物掉落一个额外丝线', font=font_b, fill=(178, 141, 76))
draw_b.text((16, 76), '额外生成 6 只稀有 3 阶神圣动物', font=font_b, fill=(136, 136, 255))
raw_body = cv2.cvtColor(np.array(pil_body), cv2.COLOR_RGB2BGR)

# 构造覆盖第 2 行 (y=48..54) 的血条掩膜，但 clean_lines 缺失第 2 行
sim_bar_mask = np.zeros((110, 320), dtype=bool)
sim_bar_mask[48:54, 60:260] = True
partial_clean_lines = [
    {'text': '神圣动物生成率提高102%', 'confidence': 0.99, 'color': 'blue', 'region': {'x': 16, 'y': 12, 'width': 210, 'height': 20}},
    {'text': '额外生成6只稀有3阶神圣动物', 'confidence': 0.99, 'color': 'blue', 'region': {'x': 16, 'y': 76, 'width': 250, 'height': 20}},
]
recovered = v._recheck_bar_damaged_lines(engine, raw_body, sim_bar_mask, partial_clean_lines, frame_height=1080)
assert len(recovered) == 3, recovered
assert any('丝线' in item['text'] for item in recovered), recovered
assert recovered[0]['region']['y'] < recovered[1]['region']['y'] < recovered[2]['region']['y'], recovered

print('PY_SPECIAL_COLORS_AND_RECHECK_OK')
`
  const output = execFileSync(PYTHON_EXE, ['-c', pySpecialColorsAndRecheck], { encoding: 'utf8', timeout: 60000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_SPECIAL_COLORS_AND_RECHECK_OK')
})

test('Python 侧 4K(3840x2160) 宽词缀+暗金末行+通货托盘 RapidOCR 实跑：不截断、fastBodyOcr、4K坐标精准映射与速率事件', () => {
  const py4kSuite = `
import sys
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts').replace(/\\/g, '\\\\')}')
import map_mechanic_vision as v
import map_mechanic_roller as mmr

W, H = 3840, 2160
templates = {k: art for k, _n, art in v.load_currency_templates()}
engine = v.get_ocr_engine()
v.warmup_ocr_engine(engine)

# 构造 4K 稀有卡片：双行标题 + 守卫行 + 4px厚分隔线 + 3条宽蓝字词缀 + 1条暗金特殊末行词缀 + 下方通货托盘
img = np.full((H, W, 3), (38, 42, 48), dtype=np.uint8)
cx, cy = 1280, 680
cw, hdr_h = 560, 108
by1 = cy + hdr_h
# 守卫行 + 分隔线 + 4 条词缀，底部紧接底边框与通货托盘
guard_y = by1 + 22
div_y_draw = by1 + 74
line_ys = [by1 + 98, by1 + 142, by1 + 186, by1 + 230]
by2 = by1 + 284

cv2.rectangle(img, (cx, cy), (cx + cw, by1), (24, 30, 36), -1)
cv2.rectangle(img, (cx, cy), (cx + cw, by1), (72, 162, 210), 4)
cv2.rectangle(img, (cx + 8, cy + 8), (cx + 68, by1 - 8), (66, 152, 198), -1)
cv2.rectangle(img, (cx + cw - 68, cy + 8), (cx + cw - 8, by1 - 8), (66, 152, 198), -1)
cv2.rectangle(img, (cx, by1), (cx + cw, by2), (10, 10, 10), -1)
# 4K 下 4px 厚内部金色分隔线（宽 70%，模拟真机花园卡片）
cv2.rectangle(img, (cx + 84, div_y_draw), (cx + cw - 84, div_y_draw + 4), (72, 128, 168), -1)
# 卡片底边框线
cv2.rectangle(img, (cx, by2), (cx + cw, by2 + 4), (76, 128, 158), -1)

pil_img = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
draw = ImageDraw.Draw(pil_img)
font_title = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 34)
font_body = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 30)
draw.text((cx + 190, cy + 12), '多节 植株', font=font_title, fill=(255, 255, 119))
draw.text((cx + 200, cy + 56), '野性根须', font=font_title, fill=(255, 255, 119))
draw.text((cx + 160, guard_y), '由神圣动物守卫', font=font_body, fill=(196, 196, 196))

line_specs = [
    ('神圣动物生成率提高 102%', (136, 136, 255), cx + 76),
    ('额外生成 6 只稀有 3 阶神圣动物', (136, 136, 255), cx + 26),
    ('神圣动物为稀有的几率提高 87%', (136, 136, 255), cx + 32),
    ('3 阶神圣动物掉落一个额外丝线', (178, 141, 76), cx + 34),
]
for idx, (txt, rgb, lx) in enumerate(line_specs):
    draw.text((lx, line_ys[idx]), txt, font=font_body, fill=rgb)
img = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)

# 下方 4K 通货托盘（icon_h = 74px）
icon_h = 74
ty = by2 + 18
currencies = ['chaos', 'scouring']
start_x = cx + (cw - len(currencies) * 100) // 2
for idx, key in enumerate(currencies):
    art = templates[key]
    iw = int(round(icon_h * art.shape[1] / art.shape[0]))
    scaled = cv2.resize(art, (iw, icon_h), interpolation=cv2.INTER_AREA)
    ix = start_x + idx * 100
    cv2.rectangle(img, (ix - 10, ty - 10), (ix + iw + 10, ty + icon_h + 10), (16, 16, 18), -1)
    alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
    roi_icon = img[ty:ty+icon_h, ix:ix+iw].astype(np.float32)
    img[ty:ty+icon_h, ix:ix+iw] = np.uint8(scaled[:, :, :3] * alpha + roi_icon * (1.0 - alpha))

# 1. 验证 4K 原图厚分隔线检测
raw_div = v._find_body_divider_y(img[by1:by2, cx:cx+cw])
assert raw_div is not None and abs(raw_div - (div_y_draw - by1)) <= 4, (raw_div, div_y_draw - by1)

# 2. 全帧 4K 实跑 RapidOCR
full_obs = v.analyze_mechanic_frame(img, engine=engine, include_title_ocr=False, fast_skip_body_ocr=True)
assert full_obs['found'] is True
assert full_obs['fastBodyOcr'] is True, f"4K 应走 ~1150p 归一化快速 text_rec 路径: {full_obs['metrics']}"
assert full_obs['bodyRegion']['height'] >= 240, f"4K 不应把宽词缀行误判底边截断: {full_obs['bodyRegion']}"
assert len(full_obs['affixLines']) == 4, full_obs['affixLines']
assert any('额外生成6只' in l.replace(' ', '') for l in full_obs['affixLines']), full_obs['affixLines']
assert any('丝线' in l for l in full_obs['affixLines']), full_obs['affixLines']
assert full_obs['currencyKeys'] == ['chaos', 'scouring'], full_obs['currencyKeys']

# 3. 4K 局部追踪 ROI + 锁定 4K iconSize + matchedRegions 4K 物理坐标映射校验
cr = full_obs['cardRegion']
roi_rect = mmr._compute_tracking_roi(cr, W, H)
assert roi_rect is not None
ox, oy, rw, rh = roi_rect
locked_sz = mmr._extract_locked_icon_size(full_obs)
assert locked_sz is not None and 60 <= locked_sz <= 86, locked_sz
roi_obs = v.analyze_mechanic_frame(
    img[oy:oy+rh, ox:ox+rw],
    anchor=(cr['x'] + cr['width'] / 2.0, cr['y'] + cr['height'] / 2.0),
    engine=engine,
    include_title_ocr=False,
    fast_skip_body_ocr=True,
    roi_offset=(ox, oy),
    full_frame_size=(W, H),
    hint_icon_size=locked_sz,
)
assert roi_obs['found'] is True and roi_obs['fastBodyOcr'] is True
assert len(roi_obs['affixLines']) == 4, roi_obs['affixLines']
assert roi_obs['currencyKeys'] == ['chaos', 'scouring'], roi_obs['currencyKeys']

preset = {
    'strategy': 'chaos',
    'targetGroups': [{
        'id': 'g1', 'name': '4K双词', 'enabled': True, 'matchMode': 'all',
        'rules': [
            {'enabled': True, 'keyword': '额外生成 # 只稀有 3 阶神圣动物', 'operator': '>=', 'value': 6},
            {'enabled': True, 'keyword': '3 阶神圣动物掉落一个额外丝线', 'operator': 'none', 'value': 0},
        ]
    }],
    'blacklist': [],
}
ev = v.evaluate_affix_rules(roi_obs['affixLines'], preset, rarity=roi_obs['rarity'], affix_line_items=roi_obs['affixLineItems'])
assert ev['satisfied'] is True and len(ev['matchedRegions']) == 2, ev
reg_line2, reg_line4 = ev['matchedRegions'][0], ev['matchedRegions'][1]
# 断言 4K 映射坐标准确落在第 2 行与第 4 行词缀的 4K 物理像素位置（绝不停留在 1150p 缩小坐标）
assert abs(reg_line2['y'] - line_ys[1]) <= 18 and reg_line2['width'] >= 360 and reg_line2['height'] >= 22, (reg_line2, line_ys[1])
assert abs(reg_line4['y'] - line_ys[3]) <= 18 and reg_line4['width'] >= 360 and reg_line4['height'] >= 22, (reg_line4, line_ys[3])
assert reg_line2['x'] >= cx and reg_line2['x'] + reg_line2['width'] <= cx + cw + 6, reg_line2
assert reg_line4['x'] >= cx and reg_line4['x'] + reg_line4['width'] <= cx + cw + 6, reg_line4

print('PY_4K_OCR_AND_COORDS_OK')
`
  const output = execFileSync(PYTHON_EXE, ['-c', py4kSuite], { encoding: 'utf8', timeout: 60000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_4K_OCR_AND_COORDS_OK')
})

test('Python 重绘探针抗托盘/地面动画/绿血条干扰、国际服 RTT 精准等待与洗词速率透传', async () => {
  const pyRepaintProbe = `
import sys, time, threading
import cv2, numpy as np
sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts').replace(/\\/g, '\\\\')}')
import map_mechanic_roller as mmr

W, H = 1920, 1080
bounds = {'left': 0, 'top': 0, 'right': W, 'bottom': H}
body_reg = {'x': 650, 'y': 400, 'width': 300, 'height': 140}
tray_reg = {'x': 610, 'y': 535, 'width': 380, 'height': 100}
obs = {'bodyRegion': body_reg, 'trayRegion': tray_reg}

def make_frame(*, text_variant='old', tray_bright=20, bg_luma=10, green_bar=False):
    img = np.full((H, W, 3), (30, 30, 30), dtype=np.uint8)
    img[body_reg['y']:body_reg['y']+body_reg['height'], body_reg['x']:body_reg['x']+body_reg['width']] = (bg_luma, bg_luma, bg_luma)
    # 模拟正文蓝字词缀（old vs new 不同行宽/位置）
    if text_variant == 'old':
        cv2.rectangle(img, (690, 425), (900, 441), (255, 136, 136), -1)
        cv2.rectangle(img, (700, 465), (890, 481), (255, 136, 136), -1)
    else:
        cv2.rectangle(img, (680, 445), (920, 463), (255, 136, 136), -1)
        cv2.rectangle(img, (685, 495), (915, 515), (76, 141, 178), -1)
    if green_bar:
        # 模拟路过召唤物绿血条横穿正文
        cv2.rectangle(img, (680, 452), (880, 460), (42, 185, 55), -1)
    # 模拟下方托盘区动态地面粒子与通货高亮剧烈波动
    img[tray_reg['y']:tray_reg['y']+tray_reg['height'], tray_reg['x']:tray_reg['x']+tray_reg['width']] = (tray_bright, min(255, tray_bright + 40), 220)
    return img

before_frame = make_frame(text_variant='old', tray_bright=20, bg_luma=10)
session_probe = mmr.MapMechanicRollerSession(
    {'preset': {}, 'playSoundOnStop': False, 'afterClickDelayMs': 190},
    stop_event=threading.Event(),
    engine=object(),
    emit_fn=lambda ev, **kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: (400, 400),
    cursor_setter=lambda x, y: True,
    click_sender=lambda h, r: True,
    frame_capturer=lambda rect, grabber=None: before_frame[rect['top']:rect['top']+rect['height'], rect['left']:rect['left']+rect['width']],
)
before_thumb, repaint_rect = session_probe._extract_repaint_probe(before_frame, obs, bounds, (0, 0))
assert before_thumb is not None and repaint_rect is not None
# 1. 严格内缩在 bodyRegion 内，绝不包含 trayRegion
assert repaint_rect['left'] > body_reg['x']
assert repaint_rect['top'] > body_reg['y']
assert repaint_rect['left'] + repaint_rect['width'] < body_reg['x'] + body_reg['width']
assert repaint_rect['top'] + repaint_rect['height'] < body_reg['y'] + body_reg['height']
assert repaint_rect['top'] + repaint_rect['height'] <= tray_reg['y'], (repaint_rect, tray_reg)

# 2. 模拟国际服回包场景：前 160ms 内托盘疯狂闪烁 + 半透明黑底背景微波动(10->36) + 绿血条闪过，160ms 正文词缀真正刷新
start_t = {'t': 0.0}
sample_times = []
def intl_capturer(rect, grabber=None):
    elapsed_ms = (time.monotonic() - start_t['t']) * 1000.0
    sample_times.append(elapsed_ms)
    if elapsed_ms < 160.0:
        cur = make_frame(text_variant='old', tray_bright=240, bg_luma=36, green_bar=(elapsed_ms >= 80.0))
    else:
        cur = make_frame(text_variant='new', tray_bright=240, bg_luma=36, green_bar=False)
    l, t, w, h = rect['left'], rect['top'], rect['width'], rect['height']
    return cur[t:t+h, l:l+w]

session_probe.frame_capturer = intl_capturer
start_t['t'] = time.monotonic()
ok, code, msg = session_probe._wait_after_click(
    wait_ms=190,
    clicked_currency='chaos',
    before_thumb=before_thumb,
    repaint_rect=repaint_rect,
)
elapsed_160 = (time.monotonic() - start_t['t']) * 1000.0
assert ok is True and code is None, (ok, code, msg)
assert elapsed_160 >= 155.0, f'不应被托盘/暗底/绿血条在 55ms 提前骗醒，实际仅等待 {elapsed_160:.1f}ms (samples={sample_times})'
assert elapsed_160 < 255.0, f'160ms 正文重绘后应立即放行，实际耗时 {elapsed_160:.1f}ms'

# 3. 模拟高延迟国际服回包（215ms 才刷新，略超 wait_ms=190ms）：触发顺延窗口并在 215ms 刷新后立刻放行，不等满 280ms
def slow_intl_capturer(rect, grabber=None):
    elapsed_ms = (time.monotonic() - start_t['t']) * 1000.0
    cur = make_frame(text_variant='new' if elapsed_ms >= 215.0 else 'old', tray_bright=255, bg_luma=32)
    l, t, w, h = rect['left'], rect['top'], rect['width'], rect['height']
    return cur[t:t+h, l:l+w]

session_probe.frame_capturer = slow_intl_capturer
start_t['t'] = time.monotonic()
ok2, code2, msg2 = session_probe._wait_after_click(
    wait_ms=190,
    clicked_currency='chaos',
    before_thumb=before_thumb,
    repaint_rect=repaint_rect,
)
elapsed_215 = (time.monotonic() - start_t['t']) * 1000.0
assert ok2 is True and code2 is None, (ok2, code2, msg2)
assert elapsed_215 >= 210.0, f'应顺延等到 215ms 国际服回包落地，实际 {elapsed_215:.1f}ms'
assert elapsed_215 < 310.0, f'215ms 刷新后应及时放行，实际 {elapsed_215:.1f}ms'

print('PY_REPAINT_PROBE_INTL_OK')
`
  const output = execFileSync(PYTHON_EXE, ['-c', pyRepaintProbe], { encoding: 'utf8', timeout: 30000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_REPAINT_PROBE_INTL_OK')

  // 验证 Manager、Pinia Store 与 Tab 模板对 rollsPerSecond / avgRoundMs 速率统计的贯通
  const emitted = []
  const manager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    onStatus: payload => emitted.push(payload)
  })
  const fakeWorker = { pid: 12345, killed: false, exitCode: null }
  manager.worker = fakeWorker
  manager.status = 'running'
  manager.rollCommandSent = true
  manager._handleWorkerEvent(fakeWorker, { event: 'clicked', operations: 4, rollsPerSecond: 3.4, avgRoundMs: 294.1, currency: 'chaos', currencyName: '混沌石' })
  assert.equal(manager.getStatus().rollsPerSecond, 3.4)
  assert.equal(manager.getStatus().avgRoundMs, 294.1)

  setActivePinia(createPinia())
  const store = useMapMechanicRollerStore()
  store.applyStatus(emitted.at(-1))
  assert.equal(store.operations, 4)
  assert.equal(store.rollsPerSecond, 3.4)
  assert.equal(store.avgRoundMs, 294.1)

  manager._handleWorkerEvent(fakeWorker, { event: 'started', maxOperations: 100 })
  assert.equal(manager.getStatus().rollsPerSecond, 0)
  store.applyStatus(emitted.at(-1))
  assert.equal(store.rollsPerSecond, 0)

  const tabSrc = readRepo('src/domains/combat/MapMechanicRollerTab.vue')
  assert.match(tabSrc, /store\.operations >= 2 && store\.rollsPerSecond > 0/)
  assert.match(tabSrc, /store\.rollsPerSecond\.toFixed\(1\)\s*\}\}\s*次\/秒/)
})

test('Python 侧玩法洗词精确区分 OCR_FAILED 与非 OCR 故障（focus_lost / 截屏异常）', () => {
  const pyOcrErrorCheck = `
import sys, threading
import numpy as np
sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts').replace(/\\/g, '\\\\')}')
import map_mechanic_roller as mmr

bounds = {'left': 0, 'top': 0, 'right': 1920, 'bottom': 1080}
dummy = np.zeros((1080, 1920, 3), dtype=np.uint8)
preset = {'strategy': 'chaos', 'targetGroups': [], 'blacklist': []}

# 1. probe 游戏未在前台 -> focus_lost，不带 OCR_FAILED
focus_sess = mmr.MapMechanicRollerSession(
    {'preset': preset, 'playSoundOnStop': False},
    stop_event=threading.Event(),
    engine=object(),
    foreground_reader=lambda: (False, '', 'not-foreground', '', None),
    poe2_checker=lambda: (False, ''),
)
focus_res = focus_sess.run_probe()
assert focus_res['success'] is False and focus_res['stopCode'] == 'focus_lost'
assert focus_res.get('errorCode') is None

orig_analyze = mmr.analyze_mechanic_frame
try:
    def boom_ocr(*_args, **_kwargs):
        raise RuntimeError('onnxruntime inference failed')
    mmr.analyze_mechanic_frame = boom_ocr

    # 2. probe OCR 识别异常 -> errorCode == OCR_FAILED
    probe_ocr_sess = mmr.MapMechanicRollerSession(
        {'preset': preset, 'playSoundOnStop': False},
        stop_event=threading.Event(),
        engine=object(),
        foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: (500, 500),
        frame_capturer=lambda rect, grabber=None: dummy,
    )
    probe_ocr_res = probe_ocr_sess.run_probe()
    assert probe_ocr_res['success'] is False and probe_ocr_res.get('errorCode') == 'OCR_FAILED', probe_ocr_res

    # 3. run_roll OCR 识别异常 -> emit error 带 errorCode == OCR_FAILED / stopCode == ocr_failed
    roll_events = []
    roll_ocr_sess = mmr.MapMechanicRollerSession(
        {'preset': preset, 'playSoundOnStop': False},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: roll_events.append((ev, kw)),
        foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: (500, 500),
        frame_capturer=lambda rect, grabber=None: dummy,
    )
    roll_ocr_res = roll_ocr_sess.run_roll()
    assert roll_ocr_res['stopCode'] == 'ocr_failed', roll_ocr_res
    err_ev = next(kw for ev, kw in roll_events if ev == 'error')
    assert err_ev.get('errorCode') == 'OCR_FAILED', err_ev

    # 4. run_roll 非 OCR 异常（截屏异常） -> emit error 带 errorCode == RUNTIME_ERROR
    runtime_events = []
    def boom_capture(_rect, grabber=None):
        raise OSError('mss grab failed')
    roll_cap_sess = mmr.MapMechanicRollerSession(
        {'preset': preset, 'playSoundOnStop': False},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: runtime_events.append((ev, kw)),
        foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: (500, 500),
        frame_capturer=boom_capture,
    )
    roll_cap_res = roll_cap_sess.run_roll()
    assert roll_cap_res['stopCode'] == 'runtime_error', roll_cap_res
    cap_err_ev = next(kw for ev, kw in runtime_events if ev == 'error')
    assert cap_err_ev.get('errorCode') == 'RUNTIME_ERROR', cap_err_ev
finally:
    mmr.analyze_mechanic_frame = orig_analyze

print('PY_MECHANIC_OCR_ERROR_CLASSIFY_OK')
`
  const output = execFileSync(PYTHON_EXE, ['-c', pyOcrErrorCheck], { encoding: 'utf8', timeout: 30000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_MECHANIC_OCR_ERROR_CLASSIFY_OK')
})

test('autoDetectCardButton 默认开启、归一化持久化且前端控制器可联动同步与透传锚点', async () => {
  const defCfg = createDefaultMechanicRollerConfig('cn')
  assert.equal(defCfg.autoDetectCardButton, true)
  assert.equal(normalizeMechanicRollerConfig({}).autoDetectCardButton, true)
  assert.equal(normalizeMechanicRollerConfig({ autoDetectCardButton: false }).autoDetectCardButton, false)
  assert.equal(normalizeMechanicRollerConfig({ autoDetectCardButton: true }).autoDetectCardButton, true)

  setActivePinia(createPinia())
  const store = useMapMechanicRollerStore()
  assert.equal(store.config.autoDetectCardButton, true)
  assert.equal(store.setAutoDetectCardButton(false), false)
  assert.equal(store.config.autoDetectCardButton, false)
  assert.equal(store.setAutoDetectCardButton(true), true)
  assert.equal(store.config.autoDetectCardButton, true)

  const syncCalls = []
  const startCalls = []
  const prewarmCalls = []
  const controller = createMapMechanicRollerController({
    combatApi: {
      syncMechanicRollerRuntime: payload => {
        syncCalls.push(payload)
        return Promise.resolve({ success: true, watchEnabled: Boolean(payload.enabled && payload.autoDetectCardButton) })
      },
      startMechanicRoller: payload => {
        startCalls.push(payload)
        return Promise.resolve({ success: true, status: { status: 'starting', running: true } })
      },
      stopMechanicRoller: () => Promise.resolve({ success: true, stopped: true }),
      prewarmMechanicRoller: opts => {
        prewarmCalls.push(opts)
        return Promise.resolve({ success: true, prewarmed: true })
      },
      shutdownMechanicRoller: () => Promise.resolve({ success: true }),
      getMechanicRollerStatus: () => Promise.resolve({ status: 'idle', running: false }),
      onMechanicRollerStatus: () => () => {}
    },
    getStore: () => store,
    getSettings: () => ({ globalShortcuts: { end: 'Alt+3' }, operationDelayMs: 40 })
  })

  await controller.setMapMechanicRollerEnabled(true, { silent: true })
  assert.ok(syncCalls.length >= 1)
  assert.equal(syncCalls.at(-1).enabled, true)
  assert.equal(syncCalls.at(-1).autoDetectCardButton, true)

  await controller.setMapMechanicCardButtonEnabled(false, { silent: true })
  assert.equal(store.config.autoDetectCardButton, false)
  assert.equal(syncCalls.at(-1).autoDetectCardButton, false)

  await controller.setMapMechanicCardButtonEnabled(true, { silent: true })
  assert.equal(store.config.autoDetectCardButton, true)
  assert.equal(syncCalls.at(-1).autoDetectCardButton, true)

  const started = await controller.startMapMechanicRoller({
    silent: true,
    triggerSource: 'card-overlay',
    slotIndex: 1,
    anchor: { x: 2520, y: 710 },
    cardRegion: { left: 2240, top: 520, width: 560, height: 380 }
  })
  assert.equal(started, true)
  assert.equal(startCalls.length, 1)
  assert.equal(startCalls[0].triggerSource, 'card-overlay')
  assert.equal(startCalls[0].slotIndex, 1)
  assert.deepEqual(startCalls[0].anchor, { x: 2520, y: 710 })
  assert.deepEqual(startCalls[0].cardRegion, { left: 2240, top: 520, width: 560, height: 380 })

  // 验证设置页与悬浮按钮路由、IPC 策略声明
  const tabSrc = readRepo('src/domains/combat/MapMechanicRollerTab.vue')
  assert.match(tabSrc, /游戏内卡片悬浮按钮/)
  assert.match(tabSrc, /autoDetectCardButton/)
  const overlaySrc = readRepo('src/domains/combat/MechanicCardOverlayView.vue')
  assert.match(overlaySrc, /自动洗词/)
  assert.match(overlaySrc, /停止洗词/)
  assert.equal(serverChannelFailure(serverContext('international'), 'combat-mechanic-card-overlay-ready'), null)
  assert.equal(
    serverChannelFailure(serverContext('international'), 'combat-mechanic-roll-sync-runtime', false, [{ enabled: false }]),
    null
  )
  controller.disposeMapMechanicRoller()
})

test('MechanicCardOverlayManager 4K DPI 坐标换算、死区防抖、双卡稳定槽位、零鼠标钩子与点击锚点开洗/停洗闭环', async () => {
  const scaleFactor = 1.5
  const screenApi = {
    getPrimaryDisplay: () => ({
      bounds: { x: 0, y: 0, width: 2560, height: 1440 },
      workArea: { x: 0, y: 0, width: 2560, height: 1400 },
      scaleFactor
    }),
    screenToDipRect: (_win, rect) => ({
      x: Math.round(rect.x / scaleFactor),
      y: Math.round(rect.y / scaleFactor),
      width: Math.max(1, Math.round(rect.width / scaleFactor)),
      height: Math.max(1, Math.round(rect.height / scaleFactor))
    })
  }

  const winBounds4k = { left: 0, top: 0, right: 3840, bottom: 2160 }
  const cardLeft = {
    trackId: 101,
    cardScreenRegion: { left: 720, top: 480, width: 540, height: 390 },
    trayScreenRegion: { left: 660, top: 864, width: 660, height: 198 },
    currencyBottomScreenY: 975,
    anchor: { x: 990, y: 675 },
    rarity: 'rare'
  }
  const cardRight = {
    trackId: 202,
    cardScreenRegion: { left: 2250, top: 510, width: 540, height: 390 },
    trayScreenRegion: { left: 2190, top: 894, width: 660, height: 198 },
    currencyBottomScreenY: 1005,
    anchor: { x: 2520, y: 705 },
    rarity: 'magic'
  }

  // 1. 4K 150% DPI 缩放精确换算：cardCenterX = (720+270)/1.5 = 660, x = 660 - width/2; bottomY = 975/1.5 = 650, y = 650 + GAP
  const dipBounds = computeCardButtonDipBounds(cardLeft, winBounds4k, screenApi, 'win32')
  assert.deepEqual(dipBounds, {
    x: 660 - Math.round(MECHANIC_CARD_BUTTON_SIZE.width / 2),
    y: 650 + MECHANIC_CARD_BUTTON_GAP_DIP,
    width: MECHANIC_CARD_BUTTON_SIZE.width,
    height: MECHANIC_CARD_BUTTON_SIZE.height
  })
  assert.equal(
    shouldUpdateOverlayBounds(dipBounds, { ...dipBounds, x: dipBounds.x + MECHANIC_CARD_MOVE_DEADZONE_DIP - 1, y: dipBounds.y + 4 }),
    false
  )
  assert.equal(
    shouldUpdateOverlayBounds(dipBounds, { ...dipBounds, x: dipBounds.x + MECHANIC_CARD_MOVE_DEADZONE_DIP }),
    true
  )

  // 2. 模拟 BrowserWindow 验证双槽位、死区、零 setIgnoreMouseEvents、运行态隐藏另一卡与点击锚点开洗/停洗
  const createdWindows = []
  class FakeCardWindow extends EventEmitter {
    constructor(options = {}) {
      super()
      this.options = options
      this.title = options.title || ''
      this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 120, height: options.height ?? 34 }
      this.visible = Boolean(options.show)
      this.destroyed = false
      this.setBoundsCalls = []
      this.sentMessages = []
      this.ignoreMouseCalls = []
      this.showCalls = []
      this.webContents = Object.assign(new EventEmitter(), {
        isLoadingMainFrame: () => false,
        send: (channel, data) => this.sentMessages.push({ channel, data })
      })
      createdWindows.push(this)
    }
    setTitle(v) { this.title = v }
    getTitle() { return this.title }
    setAlwaysOnTop() {}
    setFocusable() {}
    setContentProtection() {}
    setIgnoreMouseEvents(...args) { this.ignoreMouseCalls.push(args) }
    getBounds() { return { ...this.bounds } }
    setBounds(next) { this.bounds = { ...this.bounds, ...next }; this.setBoundsCalls.push({ ...this.bounds }) }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    show() { this.visible = true; this.showCalls.push('show') }
    showInactive() { this.visible = true; this.showCalls.push('showInactive') }
    hide() { this.visible = false; this.showCalls.push('hide') }
    loadURL() { return Promise.resolve() }
    loadFile() { return Promise.resolve() }
    close() { this.destroyed = true; this.visible = false; this.emit('closed') }
  }

  const cardOverlay = new MechanicCardOverlayManager({
    BrowserWindowClass: FakeCardWindow,
    screenApi,
    platform: 'win32',
    clickGuardMs: 0
  })
  cardOverlay.setEnabled(true)
  cardOverlay.updateDetectedCards({ cards: [cardLeft, cardRight], windowBounds: winBounds4k, foreground: true })
  assert.equal(createdWindows.length, 2)
  assert.equal(createdWindows[0].options.title, WINDOW_TITLES.MECHANIC_CARD_OVERLAY_0)
  assert.equal(createdWindows[1].options.title, WINDOW_TITLES.MECHANIC_CARD_OVERLAY_1)
  assert.equal(createdWindows[0].options.focusable, false)
  assert.equal(createdWindows[0].ignoreMouseCalls.length, 0, '绝不得调用 setIgnoreMouseEvents 避免 WH_MOUSE_LL 钩子')
  assert.equal(createdWindows[1].ignoreMouseCalls.length, 0)

  cardOverlay.markRendererReady(createdWindows[0].webContents, 0)
  cardOverlay.markRendererReady(createdWindows[1].webContents, 1)
  assert.equal(createdWindows[0].isVisible(), true)
  assert.equal(createdWindows[1].isVisible(), true)
  assert.equal(createdWindows[0].showCalls.includes('show'), false, '只能用 showInactive 绝不抢焦点')
  assert.equal(createdWindows[0].sentMessages.at(-1).channel, MECHANIC_CARD_OVERLAY_STATE_CHANNEL)
  assert.equal(createdWindows[0].sentMessages.at(-1).data.mode, 'idle')

  // 1px 抖动不触发 setBounds；4 DIP 移动才更新
  const prevBoundsCount = createdWindows[0].setBoundsCalls.length
  cardOverlay.updateDetectedCards({
    cards: [
      { ...cardLeft, cardScreenRegion: { ...cardLeft.cardScreenRegion, left: cardLeft.cardScreenRegion.left + 2 } },
      cardRight
    ],
    windowBounds: winBounds4k,
    foreground: true
  })
  assert.equal(createdWindows[0].setBoundsCalls.length, prevBoundsCount, '小于 3 DIP 死区不应重复 setBounds')

  // 调换上报顺序仍按 trackId 稳定绑定原槽位
  cardOverlay.updateDetectedCards({ cards: [cardRight, cardLeft], windowBounds: winBounds4k, foreground: true })
  assert.equal(cardOverlay.getSlotActionTarget(0).trackId, 101)
  assert.equal(cardOverlay.getSlotActionTarget(1).trackId, 202)

  // 3. 与 MapMechanicRollerManager 闭环：同步配置触发 set_watch -> 点击 slot 1 携带右侧卡片 anchor 开洗 -> 隐藏 slot 0 -> 再次点击停止
  const writtenCommands = []
  let fakeChild = null
  const manager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    cardOverlay,
    resolveScriptPath: () => 'fake_map_mechanic_roller.py',
    spawnOperation: () => {
      const child = Object.assign(new EventEmitter(), {
        pid: 43210,
        killed: false,
        exitCode: null,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: {
          destroyed: false,
          write: chunk => {
            for (const line of String(chunk).split('\n').filter(Boolean)) {
              writtenCommands.push(JSON.parse(line))
            }
          }
        },
        kill: () => { child.killed = true; child.exitCode = 0 }
      })
      fakeChild = child
      setTimeout(() => child.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 10)
      return child
    }
  })

  const cfg = createDefaultMechanicRollerConfig('cn')
  cfg.enabled = true
  cfg.autoDetectCardButton = true
  manager.syncRuntimeConfig({ enabled: true, autoDetectCardButton: true, config: cfg, preset: cfg.presets[0] })
  await manager.ensureWorker()
  assert.ok(writtenCommands.some(c => c.cmd === 'set_watch' && c.enabled === true), 'worker 就绪后应自动发送 set_watch=true')

  // 点击 slot 1（右侧卡片）开洗
  const clickStartRes = await manager.handleCardOverlayClick({ slotIndex: 1 })
  assert.equal(clickStartRes.success, true)
  const rollCmd = writtenCommands.find(c => c.cmd === 'roll')
  assert.ok(rollCmd)
  assert.equal(rollCmd.config.triggerSource, 'card-overlay')
  assert.deepEqual(rollCmd.config.anchor, { x: 2520, y: 705 })
  assert.equal(createdWindows[0].isVisible(), false, '洗右侧卡时应暂时隐藏左侧未洗卡片按钮')
  assert.equal(createdWindows[1].isVisible(), true)
  assert.equal(createdWindows[1].sentMessages.at(-1).data.mode, 'running')

  // worker 上报 started + clicked -> 按钮实时显示次数
  fakeChild.stdout.write(`EVENT ${JSON.stringify({ event: 'started', maxOperations: 100, windowBounds: winBounds4k })}\n`)
  fakeChild.stdout.write(`EVENT ${JSON.stringify({ event: 'clicked', operations: 5, windowBounds: winBounds4k, cardScreenRegion: cardRight.cardScreenRegion, currencyBottomScreenY: 1005 })}\n`)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(createdWindows[1].sentMessages.at(-1).data.operations, 5)

  // 再次点击按钮立即停止洗词
  const stopPromise = manager.handleCardOverlayClick({ slotIndex: 1 })
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.ok(writtenCommands.some(c => c.cmd === 'stop'))
  fakeChild.stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', stopCode: 'user_stopped', reason: '已手动停止', operations: 5, autoTriggered: false })}\n`)
  const stopRes = await stopPromise
  assert.equal(stopRes.success, true)
  assert.equal(createdWindows[1].sentMessages.at(-1).data.mode, 'idle', '非自动开启停机后恢复待命按钮')

  // 模拟 autoTriggered 停机 -> 立即隐藏所有悬浮按钮
  cardOverlay.setRollingState({ running: true, activeSlotIndex: 1, operations: 6 })
  cardOverlay.setRollingState({ running: false, autoTriggered: true })
  assert.equal(createdWindows[1].isVisible(), false, '自动点击开启后应立即隐藏悬浮按钮')

  // 关闭卡片按钮开关 -> 下发 set_watch=false
  manager.syncRuntimeConfig({ enabled: true, autoDetectCardButton: false, config: { ...cfg, autoDetectCardButton: false }, preset: cfg.presets[0] })
  assert.ok(writtenCommands.some(c => c.cmd === 'set_watch' && c.enabled === false))

  await manager.cleanup()
})

test('Python 4K 无卡极速粗筛、单卡/双卡检出、无通货槽零误报、Watcher 三档防抖与按钮启动移鼠宽限实跑验证', () => {
  const pyCheck = `
import json, sys, time, threading
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/scripts'))})
import cv2, numpy as np
import map_mechanic_vision as v
import map_mechanic_roller as r

templates = v.load_currency_templates()
icon_map = {k: art for k, _name, art in templates}

def paste_rgba(canvas, rgba, x, y, size):
    w = max(8, int(round(size * rgba.shape[1] / rgba.shape[0])))
    scaled = cv2.resize(rgba, (w, size), interpolation=cv2.INTER_AREA)
    alpha = (scaled[:, :, 3:4].astype(np.float32) / 255.0)
    roi = canvas[y:y+size, x:x+w].astype(np.float32)
    blended = scaled[:, :, :3].astype(np.float32) * alpha + roi * (1.0 - alpha)
    canvas[y:y+size, x:x+w] = np.clip(blended, 0, 255).astype(np.uint8)

def draw_synthetic_4k_card(canvas, cx, top_y, with_tray=True):
    card_w, hdr_h, body_h = 560, 68, 310
    x1 = cx - card_w // 2
    x2 = x1 + card_w
    body_y1 = top_y + hdr_h
    body_y2 = body_y1 + body_h
    # 稀有暗金双线标题栏 + 亮黄文字特征
    canvas[top_y:body_y1, x1:x2] = (18, 42, 68)
    cv2.rectangle(canvas, (x1, top_y), (x2, top_y + 4), (58, 168, 224), -1)
    cv2.rectangle(canvas, (x1, body_y1 - 4), (x2, body_y1), (58, 168, 224), -1)
    cv2.rectangle(canvas, (x1 + 10, top_y + 10), (x1 + 60, body_y1 - 10), (50, 155, 215), -1)
    cv2.rectangle(canvas, (x2 - 60, top_y + 10), (x2 - 10, body_y1 - 10), (50, 155, 215), -1)
    cv2.putText(canvas, 'HARVEST ROOT', (x1 + 145, top_y + 48), cv2.FONT_HERSHEY_SIMPLEX, 1.15, (115, 245, 255), 3, cv2.LINE_AA)
    # 纯黑正文盒 + 蓝紫词缀文字
    canvas[body_y1:body_y2, x1:x2] = (8, 8, 10)
    for idx, line in enumerate(['85% increased Sacred Fauna spawn rate', 'Sacred Fauna have 40% increased Pack Size', 'Contains 6 additional Items', '120% increased Item Rarity']):
        cv2.putText(canvas, line, (x1 + 42, body_y1 + 62 + idx * 58), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (255, 136, 136), 2, cv2.LINE_AA)
    if with_tray:
        tray_y = body_y2 + 18
        for idx, key in enumerate(('alchemy', 'scouring', 'chaos')):
            sx = cx - 135 + idx * 100
            cv2.rectangle(canvas, (sx - 10, tray_y - 10), (sx + 82, tray_y + 82), (16, 16, 18), -1)
            paste_rgba(canvas, icon_map[key], sx, tray_y, 72)

# 1. 4K 无卡画面（亮图 & 暗黑图）粗筛均应 < 15ms 且返回 0 张
rng = np.random.default_rng(7)
no_card = rng.integers(55, 175, (2160, 3840, 3), dtype=np.uint8)
v.fast_screen_has_card_candidate(no_card)  # warmup
t0 = time.perf_counter()
for _ in range(5):
    assert v.detect_watchable_mechanic_cards(no_card) == []
avg_empty_ms = (time.perf_counter() - t0) * 1000.0 / 5.0
assert avg_empty_ms < 15.0, f'4K 无卡粗筛耗时过高: {avg_empty_ms:.2f}ms'

# 2. 4K 单卡检出
single_4k = np.full((2160, 3840, 3), 72, dtype=np.uint8)
draw_synthetic_4k_card(single_4k, 1600, 620, with_tray=True)
single_cards = v.detect_watchable_mechanic_cards(single_4k, max_cards=2)
assert len(single_cards) == 1, single_cards
assert single_cards[0]['currencyCount'] >= 1
assert single_cards[0]['currencyBottomY'] > single_cards[0]['cardRegion']['y'] + single_cards[0]['cardRegion']['height']

# 3. 4K 同屏左右双卡检出
dual_4k = np.full((2160, 3840, 3), 72, dtype=np.uint8)
draw_synthetic_4k_card(dual_4k, 1020, 560, with_tray=True)
draw_synthetic_4k_card(dual_4k, 2560, 600, with_tray=True)
dual_cards = v.detect_watchable_mechanic_cards(dual_4k, max_cards=2)
assert len(dual_cards) == 2, dual_cards
assert abs(dual_cards[0]['center']['x'] - 1020) < 40
assert abs(dual_cards[1]['center']['x'] - 2560) < 40

# 4. 无通货槽黑底文本干扰框（模拟装备 Tooltip / 怪物词缀框）返回 0 张（零误报）
no_tray_4k = np.full((2160, 3840, 3), 72, dtype=np.uint8)
draw_synthetic_4k_card(no_tray_4k, 1020, 560, with_tray=False)
draw_synthetic_4k_card(no_tray_4k, 2560, 600, with_tray=False)
assert v.detect_watchable_mechanic_cards(no_tray_4k, max_cards=2) == []

# 5. Watcher 三档与连续多帧漏检防抖隐藏（默认 5 帧）/ 失焦立即隐藏验证
events = []
bounds = {'left': 0, 'top': 0, 'right': 3840, 'bottom': 2160}
state = {'fg': True, 'cards': single_cards}
watcher = r.MechanicCardWatcher(
    emit_fn=lambda ev, **kw: events.append((ev, kw)),
    foreground_reader=lambda: (state['fg'], 'Path of Exile', 'ok', 'PathOfExile.exe', bounds if state['fg'] else None),
    poe2_checker=lambda: (False, ''),
    frame_capturer=lambda rect, grabber=None: np.zeros((rect['height'], rect['width'], 3), dtype=np.uint8),
    card_detector=lambda frame, **kw: list(state['cards']),
    cursor_getter=lambda: (50, 50),
)
assert watcher.miss_hide_threshold == 5
assert watcher.show_confirm_frames == 3
# 档位 1 -> 连续 2 帧仅进入待确认快速复核档（不弹按钮），第 3 帧稳定一致才晋升并切档位 2
wait_c1 = watcher.step()
assert wait_c1 == watcher.confirm_interval_sec and len(events) == 0
wait_c2 = watcher.step()
assert wait_c2 == watcher.confirm_interval_sec and len(events) == 0
wait1 = watcher.step()
assert wait1 == watcher.track_interval_sec
assert len(events) == 1 and len(events[-1][1]['cards']) == 1
tid1 = events[-1][1]['cards'][0]['trackId']
# 连续 4 帧漏检（技能特效遮挡）保持按钮不闪断
state['cards'] = []
for _ in range(4):
    wait_miss = watcher.step()
    assert wait_miss == watcher.track_interval_sec
    assert len(watcher.tracks) == 1 and watcher.tracks[0]['trackId'] == tid1
# 连续第 5 帧漏检立即隐藏并回档位 1
wait3 = watcher.step()
assert wait3 == watcher.idle_interval_sec
assert len(watcher.tracks) == 0 and len(events[-1][1]['cards']) == 0
# 再次连续 3 帧检出后失焦（档位 0）立即隐藏
state['cards'] = single_cards
for _ in range(3):
    watcher.step()
assert len(events[-1][1]['cards']) == 1
state['fg'] = False
wait4 = watcher.step()
assert wait4 == watcher.background_interval_sec
assert events[-1][1]['cards'] == [] and events[-1][1]['foreground'] is False

# 6. card-overlay 触发启动初期移鼠宽限 + 首次程序移鼠后立刻恢复移鼠急停
cursor_pos = {'p': (1000, 1020)}
session = r.MapMechanicRollerSession(
    {'preset': {}, 'stopOnMouseMove': True, 'mouseMoveThresholdPx': 28, 'triggerSource': 'card-overlay', 'anchor': {'x': 1000, 'y': 700}},
    stop_event=threading.Event(),
    cursor_getter=lambda: cursor_pos['p'],
    cursor_setter=lambda x, y: (cursor_pos.__setitem__('p', (x, y)), True)[1],
)
session._mouse_stop_grace_until = time.monotonic() + 0.24
session.expected_cursor = None
cursor_pos['p'] = (1045, 1060)  # 启动宽限期内松手微移不误急停
assert session._user_moved_mouse() is False
# 程序首次移鼠点击通货后立即锁定基准，再大幅移鼠立刻急停
session._move_cursor_programmatically(1000, 960)
assert session._mouse_stop_grace_until == 0.0
assert session._user_moved_mouse() is False
cursor_pos['p'] = (1200, 960)
assert session._user_moved_mouse() is True

print(json.dumps({'ok': True, 'avg_empty_ms': round(avg_empty_ms, 2)}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 45000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
  assert.ok(parsed.avg_empty_ms < 15.0)
})

test('P0-1: 旧 Worker 迟到 close/error/残余 stdout 事件绝不污染新 Worker 状态、watch 与互斥锁', async () => {
  const createdChildren = []
  const overlayCards = []
  const lock = new AutomationLock()

  const makeChild = pid => {
    const child = Object.assign(new EventEmitter(), {
      pid,
      killed: false,
      exitCode: null,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: {
        destroyed: false,
        written: [],
        write(chunk) {
          for (const line of String(chunk).split('\n').filter(Boolean)) {
            this.written.push(JSON.parse(line))
          }
        }
      },
      kill() {
        // 故意延迟异步 close，模拟真实 OS 进程退出回调晚于新 Worker 启动到达
        child.killed = true
        child.exitCode = 0
      }
    })
    createdChildren.push(child)
    return child
  }

  const manager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    automationLock: lock,
    cardOverlay: {
      setEnabled() {},
      updateDetectedCards: payload => overlayCards.push(payload),
      setRollingState() {}
    },
    resolveScriptPath: () => 'fake_map_mechanic_roller.py',
    spawnOperation: () => {
      const child = makeChild(50000 + createdChildren.length)
      setTimeout(() => child.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 5)
      return child
    },
    stopProcess: async target => {
      target.kill()
      return true
    }
  })

  const cfg = createDefaultMechanicRollerConfig('cn')
  cfg.enabled = true
  cfg.autoDetectCardButton = true
  manager.syncRuntimeConfig({ enabled: true, autoDetectCardButton: true, config: cfg, preset: cfg.presets[0] })

  const childA = await manager.ensureWorker()
  assert.equal(manager.getStatus().workerReady, true)
  assert.equal(childA.stdin.written.some(c => c.cmd === 'set_watch' && c.enabled === true), true)

  // 退役旧 Worker A（暂不立即触发 close），随即拉起新 Worker B 并开始洗词
  await manager._terminateWorker()
  const startRes = await manager.start({ config: cfg, preset: cfg.presets[0] })
  assert.equal(startRes.success, true)
  const childB = manager.worker
  assert.notEqual(childB, childA)
  childB.stdout.write(`EVENT ${JSON.stringify({ event: 'started', maxOperations: 50 })}\n`)
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(manager.status, 'running')
  assert.equal(manager.lockHeld, true)

  // 旧 Worker A 此时冲刷残余 stdout 并触发迟到的 error + close
  childA.stdout.write(`EVENT ${JSON.stringify({ event: 'cards_detected', cards: [{ trackId: 999 }] })}\n`)
  childA.stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', stopCode: 'runtime_error', reason: 'stale' })}\n`)
  childA.emit('error', new Error('stale worker error'))
  childA.emit('close', 1)
  await new Promise(resolve => setTimeout(resolve, 20))

  // 新 Worker B 的运行态、workerReady、watchSent 与互斥锁必须完好无损
  assert.equal(manager.worker, childB)
  assert.equal(manager.getStatus().workerReady, true)
  assert.equal(manager.status, 'running')
  assert.equal(manager.lockHeld, true)
  assert.equal(lock.owner, 'map-mechanic-roller')
  assert.equal(overlayCards.length, 0, '旧 Worker 残余 cards_detected 必须被丢弃')

  await manager.cleanup()
})

test('P0-2: 管理员游戏零 UAC 只读预热 Worker 及点击开洗自动退役升级提权 Worker 闭环', async () => {
  const spawnOpCalls = []
  const fallbackCalls = []
  const lock = new AutomationLock()
  let hasActiveHost = false
  let needElevated = true

  const makeMockChild = (pid, elevated = undefined) => {
    const child = Object.assign(new EventEmitter(), {
      pid,
      killed: false,
      exitCode: null,
      ...(elevated !== undefined ? { elevated } : {}),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: {
        destroyed: false,
        written: [],
        write(chunk) {
          for (const line of String(chunk).split('\n').filter(Boolean)) {
            this.written.push(JSON.parse(line))
          }
        }
      },
      kill() {
        child.killed = true
        child.exitCode = 0
        setTimeout(() => child.emit('close', 0), 5)
      }
    })
    setTimeout(() => child.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 8)
    return child
  }

  const manager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    automationLock: lock,
    elevatedAutomation: {
      hasActiveConnection: () => hasActiveHost,
      shouldUseElevatedHost: async () => needElevated
    },
    platform: 'win32',
    resolveScriptPath: () => 'fake_map_mechanic_roller.py',
    spawnOperation: opts => {
      spawnOpCalls.push(opts)
      hasActiveHost = true
      return makeMockChild(61000 + spawnOpCalls.length, true)
    },
    fallbackSpawn: (...args) => {
      fallbackCalls.push(args)
      return makeMockChild(60000 + fallbackCalls.length)
    },
    stopProcess: async target => {
      target.kill()
      return true
    }
  })

  const cfg = createDefaultMechanicRollerConfig('cn')
  cfg.enabled = true
  cfg.autoDetectCardButton = true
  manager.syncRuntimeConfig({ enabled: true, autoDetectCardButton: true, config: cfg, preset: cfg.presets[0] })

  // 1. 路径 B：游戏以管理员运行且尚未连接提权 Host -> prewarm 零 UAC 走 fallbackSpawn 启动只读 watch Worker
  const preRes = await manager.prewarm({ primeOverlay: false, prewarmWorker: true })
  assert.equal(preRes.success, true)
  assert.equal(preRes.prewarmed, true)
  assert.equal(preRes.readOnlyWatch, true)
  assert.equal(spawnOpCalls.length, 0, '预热期绝不能触发提权 spawnOperation 弹 UAC')
  assert.equal(fallbackCalls.length, 1)
  const readOnlyWorker = manager.worker
  assert.equal(readOnlyWorker.isRemoteElevated, false)
  assert.equal(readOnlyWorker.stdin.written.some(c => c.cmd === 'set_watch' && c.enabled === true), true)

  // 2. 点击开洗（start）-> 自动退役普通权限旧 Worker，拉起提权新 Worker，保留 start() 状态并下发 roll + 恢复 watch
  const startRes = await manager.start({
    config: cfg,
    preset: cfg.presets[0],
    triggerSource: 'card-overlay',
    slotIndex: 0,
    anchor: { x: 1000, y: 700 }
  })
  assert.equal(startRes.success, true)
  assert.equal(spawnOpCalls.length, 1, '开洗需要鼠标注入权限，应升级调用 spawnOperation')
  assert.equal(spawnOpCalls[0].forceElevated, true)
  assert.equal(readOnlyWorker.stdin.written.some(c => c.cmd === 'shutdown'), true, '旧只读 Worker 应收到 shutdown 并退役')
  const elevatedWorker = manager.worker
  assert.notEqual(elevatedWorker, readOnlyWorker)
  assert.equal(elevatedWorker.isRemoteElevated, true)
  assert.equal(manager.lockHeld, true)
  assert.equal(elevatedWorker.stdin.written.some(c => c.cmd === 'set_watch' && c.enabled === true), true, '提权新 Worker ready 后应无缝恢复后台 watch')
  assert.equal(elevatedWorker.stdin.written.some(c => c.cmd === 'roll'), true, '提权新 Worker 应立即执行本次 roll')

  // 3. 已有活跃提权 Host 时再次预热/开洗直接复用提权 Worker，不重复重建
  elevatedWorker.stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', stopCode: 'matched', reason: '达标', operations: 3 })}\n`)
  await new Promise(resolve => setTimeout(resolve, 15))
  const secondStart = await manager.start({ config: cfg, preset: cfg.presets[0] })
  assert.equal(secondStart.success, true)
  assert.equal(spawnOpCalls.length, 1, '已是提权 Worker 时直接复用，不得重复拉起')

  await manager.cleanup()
})

test('P1-2 & P2-2 & P2-3: 冷启动取消解锁 cardOverlay.rolling、starting 拦 cards_detected、失败顶部反馈与双卡快捷键精准定位', async () => {
  const scaleFactor = 1
  const screenApi = {
    getPrimaryDisplay: () => ({
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      scaleFactor
    }),
    screenToDipRect: (_w, rect) => ({ ...rect })
  }

  class FakeCardWin extends EventEmitter {
    constructor(options = {}) {
      super()
      this.options = options
      this.title = options.title || ''
      this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 120, height: options.height ?? 34 }
      this.visible = false
      this.destroyed = false
      this.sentMessages = []
      this.webContents = Object.assign(new EventEmitter(), {
        isLoadingMainFrame: () => false,
        send: (channel, data) => this.sentMessages.push({ channel, data })
      })
    }
    setTitle(v) { this.title = v }
    getTitle() { return this.title }
    setAlwaysOnTop() {}
    setFocusable() {}
    setContentProtection() {}
    getBounds() { return { ...this.bounds } }
    setBounds(next) { this.bounds = { ...this.bounds, ...next } }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    loadURL() { return Promise.resolve() }
    loadFile() { return Promise.resolve() }
    close() { this.destroyed = true; this.visible = false; this.emit('closed') }
  }

  const cardOverlay = new MechanicCardOverlayManager({
    BrowserWindowClass: FakeCardWin,
    screenApi,
    platform: 'win32',
    readyFallbackMs: 0,
    clickGuardMs: 0
  })
  cardOverlay.setEnabled(true)

  const winBounds = { left: 0, top: 0, right: 1920, bottom: 1080 }
  const cardLeft = {
    trackId: 11,
    cardScreenRegion: { left: 320, top: 260, width: 320, height: 220 },
    trayScreenRegion: { left: 290, top: 486, width: 380, height: 110 },
    currencyBottomScreenY: 545,
    anchor: { x: 480, y: 370 },
    rarity: 'rare'
  }
  const cardRight = {
    trackId: 22,
    cardScreenRegion: { left: 1120, top: 280, width: 320, height: 220 },
    trayScreenRegion: { left: 1090, top: 506, width: 380, height: 110 },
    currencyBottomScreenY: 565,
    anchor: { x: 1280, y: 390 },
    rarity: 'rare'
  }

  cardOverlay.updateDetectedCards({ cards: [cardLeft, cardRight], windowBounds: winBounds, foreground: true })
  const win0 = cardOverlay.slots[0].window
  const win1 = cardOverlay.slots[1].window

  // P2-4: did-finish-load 不抢先置 ready 显示空白窗；伪造 sender 的 markRendererReady 必须被拒绝
  win0.webContents.emit('did-finish-load')
  assert.equal(win0.isVisible(), false, 'did-finish-load 不应抢在 Vue ready 握手前显示空白窗')
  const fakeSender = new EventEmitter()
  assert.equal(cardOverlay.markRendererReady(fakeSender, 0), null, '不匹配的 sender 不得篡改 slot 0 就绪态')
  assert.equal(cardOverlay.markRendererReady(win1.webContents, 0), null, 'slot 1 sender 传错 slotIndex=0 必须被拒绝')
  assert.equal(win0.isVisible(), false)
  cardOverlay.markRendererReady(win0.webContents, 0)
  cardOverlay.markRendererReady(win1.webContents, 1)
  assert.equal(win0.isVisible(), true)
  assert.equal(win1.isVisible(), true)

  // 1. P1-2: 冷启动期间点击卡片悬浮按钮后立刻 stop() -> cardOverlay.rolling 必须恢复 false 且后续 cards_detected 正常生效
  let slowChild = null
  const feedbackEvents = []
  const lock = new AutomationLock()
  const manager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    automationLock: lock,
    cardOverlay,
    feedbackOverlay: {
      showForStatus: payload => feedbackEvents.push(payload),
      clearHighlights: () => {},
      resolveEmergencyStopShortcut: () => 'F7'
    },
    resolveScriptPath: () => 'fake_map_mechanic_roller.py',
    spawnOperation: () => {
      slowChild = Object.assign(new EventEmitter(), {
        pid: 70001,
        killed: false,
        exitCode: null,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: { destroyed: false, write() {} },
        kill() { slowChild.killed = true; slowChild.exitCode = 0; slowChild.emit('close', 0) }
      })
      return slowChild
    }
  })

  const cfg = createDefaultMechanicRollerConfig('cn')
  cfg.enabled = true
  cfg.autoDetectCardButton = true
  manager.syncRuntimeConfig({ enabled: true, autoDetectCardButton: true, config: cfg, preset: cfg.presets[0] })

  const coldStartPromise = manager.handleCardOverlayClick({ slotIndex: 1 })
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(manager.status, 'starting')
  assert.equal(cardOverlay.rolling, true)

  // starting 期间收到的 cards_detected 必须被拦截
  manager._handleWorkerEvent(slowChild, { event: 'cards_detected', cards: [cardLeft], windowBounds: winBounds, foreground: true })
  assert.equal(win0.isVisible(), false, 'starting 期 cards_detected 不应刷新 idle 按钮')

  // 冷启动尚未发出 roll 时立即急停取消
  const cancelRes = await manager.stop('user')
  assert.equal(cancelRes.success, true)
  assert.equal(cardOverlay.rolling, false, '冷启动取消后 cardOverlay.rolling 必须重置为 false')
  assert.equal(manager.activeCardOverlaySlot, null)
  assert.equal(manager.activeRollAnchor, null)
  assert.equal(manager.activeRollCardRegion, null)

  // 让 worker 就绪，coldStartPromise 安全返回 cancelled，随后 cards_detected 应正常恢复双卡显示
  slowChild.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`)
  const coldStartRes = await coldStartPromise
  assert.equal(coldStartRes.cancelled, true)
  manager._handleWorkerEvent(slowChild, { event: 'cards_detected', cards: [cardLeft, cardRight], windowBounds: winBounds, foreground: true })
  assert.equal(win0.isVisible(), true)
  assert.equal(win1.isVisible(), true)

  // 2. P2-2: 互斥锁被占用或规则无效时点击悬浮按钮，游戏内顶部应弹出错误提示
  lock.acquire('other-automation')
  feedbackEvents.length = 0
  const busyRes = await manager.handleCardOverlayClick({ slotIndex: 0 })
  assert.equal(busyRes.success, false)
  assert.equal(busyRes.busy, true)
  assert.equal(feedbackEvents.some(e => e.event === 'error' && e.stopCode === 'busy'), true, '互斥锁占用时应弹出游戏内错误反馈')
  lock.release('other-automation')

  // 3. P2-3: 双卡同屏快捷键启动时，started 带物理 anchor(靠近右侧卡) -> 精准直绑 slot 1 不误绑 slot 0
  const hotkeyStart = await manager.start({ config: cfg, preset: cfg.presets[0] })
  assert.equal(hotkeyStart.success, true)
  assert.equal(manager.emergencyStopShortcut, 'F7', '缺省急停热键应实时回落 feedbackOverlay 配置')
  // 若 started 未带 anchor，先隐藏待命按钮等待 progress，绝不盲猜 slot 0
  cardOverlay.setRollingState({ running: true, operations: 0 })
  assert.equal(win0.isVisible(), false, '无锚点时绝不首帧误绑 slot 0')
  assert.equal(win1.isVisible(), false)
  // 真实 started 带上右侧卡鼠标物理 anchor -> 立即精准锁定 slot 1
  slowChild.stdout.write(`EVENT ${JSON.stringify({ event: 'started', maxOperations: 100, windowBounds: winBounds, anchor: { x: 1290, y: 400 } })}\n`)
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(win0.isVisible(), false)
  assert.equal(win1.isVisible(), true, 'started 携带右侧卡 anchor 时应精准绑定 slot 1')
  assert.equal(win1.sentMessages.at(-1).data.mode, 'running')

  await manager.cleanup()
})

test('P1-4 & P2-1 & P2-4: 时序与急停热键实时同步、底部贴边按钮避让通货托盘与 createServices 注入外链策略', async () => {
  // 1. P1-4: MapMechanicRollerManager.updateAutomationTiming + controller 监听 settingsStore 变更触发同步
  const syncPayloads = []
  setActivePinia(createPinia())
  const store = useMapMechanicRollerStore()
  const settingsSubscribers = []
  const fakeSettings = {
    globalShortcuts: { end: 'Alt+3' },
    operationDelayMs: 40,
    fixedTiming: { keyHoldMs: 15 },
    $subscribe(cb) {
      settingsSubscribers.push(cb)
      return () => {
        const idx = settingsSubscribers.indexOf(cb)
        if (idx >= 0) settingsSubscribers.splice(idx, 1)
      }
    }
  }
  const controller = createMapMechanicRollerController({
    combatApi: {
      syncMechanicRollerRuntime: payload => {
        syncPayloads.push(payload)
        return Promise.resolve({ success: true, watchEnabled: false })
      },
      getMechanicRollerStatus: async () => null,
      onMechanicRollerStatus: () => () => {},
      prewarmMechanicRoller: async () => ({ success: true, prewarmed: false })
    },
    getStore: () => store,
    getSettings: () => fakeSettings
  })
  await controller.initMapMechanicRoller()
  const countAfterInit = syncPayloads.length
  fakeSettings.operationDelayMs = 85
  fakeSettings.globalShortcuts.end = 'F9'
  for (const cb of settingsSubscribers) cb()
  await new Promise(resolve => setTimeout(resolve, 90))
  assert.ok(syncPayloads.length > countAfterInit, 'settingsStore 时序/急停热键变更应触发 runtime 同步')
  assert.equal(syncPayloads.at(-1).automationTiming.operationDelayMs, 85)
  assert.equal(syncPayloads.at(-1).emergencyStopShortcut, 'F9')
  controller.disposeMapMechanicRoller()

  // 验证 manager.updateAutomationTiming 刷新 runtimeConfig 且点击悬浮按钮下发新时序
  const written = []
  const mgr = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    resolveScriptPath: () => 'fake.py',
    spawnOperation: () => {
      const c = Object.assign(new EventEmitter(), {
        pid: 80001,
        killed: false,
        exitCode: null,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: {
          destroyed: false,
          write: chunk => {
            for (const line of String(chunk).split('\n').filter(Boolean)) written.push(JSON.parse(line))
          }
        },
        kill: () => { c.killed = true; c.exitCode = 0; c.emit('close', 0) }
      })
      setTimeout(() => c.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 5)
      return c
    }
  })
  const cfg = createDefaultMechanicRollerConfig('cn')
  cfg.enabled = true
  mgr.syncRuntimeConfig({ enabled: true, autoDetectCardButton: true, config: cfg, preset: cfg.presets[0], automationTiming: { operationDelayMs: 40 } })
  mgr.updateAutomationTiming({ operationDelayMs: 95, fixedTiming: { buttonHoldMs: 28 } })
  await mgr.handleCardOverlayClick({ slotIndex: 0 })
  const rollCmd = written.find(c => c.cmd === 'roll')
  assert.equal(rollCmd.config.operation_delay_ms, 95)
  assert.equal(rollCmd.config.fixed_timing.button_hold_ms, 28)
  await mgr.cleanup()

  // 2. P2-1: 卡片贴近屏幕底部时，悬浮按钮自动避让通货托盘（先右侧、次左侧、再标题栏正上方），绝不覆盖通货点击区
  const screen1080 = {
    getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }),
    screenToDipRect: (_w, rect) => ({ ...rect })
  }
  const win1080 = { left: 0, top: 0, right: 1920, bottom: 1080 }
  const overlaps = (btn, tray) => (
    btn.x < tray.left + tray.width
    && btn.x + btn.width > tray.left
    && btn.y < tray.top + tray.height
    && btn.y + btn.height > tray.top
  )

  // 贴底居中 -> 避让到通货托盘右侧
  const bottomCenterCard = {
    cardScreenRegion: { left: 760, top: 680, width: 320, height: 280 },
    trayScreenRegion: { left: 730, top: 965, width: 380, height: 95 },
    currencyBottomScreenY: 1055
  }
  const rightBounds = computeCardButtonDipBounds(bottomCenterCard, win1080, screen1080, 'win32')
  assert.equal(overlaps(rightBounds, bottomCenterCard.trayScreenRegion), false, '贴底居中卡片按钮不得覆盖通货托盘')
  assert.ok(rightBounds.x >= bottomCenterCard.trayScreenRegion.left + bottomCenterCard.trayScreenRegion.width)

  // 贴底且贴右 -> 右侧无空间自动避让到通货托盘左侧
  const bottomRightCard = {
    cardScreenRegion: { left: 1520, top: 680, width: 340, height: 280 },
    trayScreenRegion: { left: 1490, top: 965, width: 400, height: 95 },
    currencyBottomScreenY: 1055
  }
  const leftBounds = computeCardButtonDipBounds(bottomRightCard, win1080, screen1080, 'win32')
  assert.equal(overlaps(leftBounds, bottomRightCard.trayScreenRegion), false, '贴底贴右卡片按钮应避让到托盘左侧')
  assert.ok(leftBounds.x + leftBounds.width <= bottomRightCard.trayScreenRegion.left)

  // 贴底且左右皆窄 -> 自动避让到卡片标题栏正上方
  const narrowWin = { left: 0, top: 0, right: 500, bottom: 1080 }
  const bottomFullWidthCard = {
    cardScreenRegion: { left: 60, top: 680, width: 380, height: 280 },
    trayScreenRegion: { left: 40, top: 965, width: 420, height: 95 },
    currencyBottomScreenY: 1055
  }
  const topBounds = computeCardButtonDipBounds(bottomFullWidthCard, narrowWin, screen1080, 'win32')
  assert.equal(overlaps(topBounds, bottomFullWidthCard.trayScreenRegion), false, '左右空间均不足时应避让到卡片标题栏正上方')
  assert.ok(topBounds.y + topBounds.height <= bottomFullWidthCard.cardScreenRegion.top)

  // 3. P2-4 源码核验：createServices 补传 installExternalLinkPolicy；map_mechanic_vision 无永假条件
  const servicesSrc = readRepo('electron/bootstrap/createServices.js')
  assert.match(servicesSrc, /new MechanicCardOverlayManager\(\{[\s\S]*installExternalLinkPolicy/)
  const visionSrc = readRepo('src/assets/scripts/map_mechanic_vision.py')
  assert.doesNotMatch(visionSrc, /hard_sb_cap\s*<\s*sb/)
})

test('P0-3 & P1-1 & P1-3: Python emit 原子锁、Watcher 启停互斥与 resume 双卡恢复、4K 暗黑普通白卡/中文未鉴定卡与抗干扰检出', () => {
  const pyRegression = `
import io, json, sys, time, threading
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/scripts'))})
import cv2, numpy as np
import poe_runtime_common as common
import map_mechanic_vision as v
import map_mechanic_roller as r

# 1. P0-3: emit() 多线程并发写 stdout 零行交错
buf = io.StringIO()
orig_stdout = sys.stdout
sys.stdout = buf
try:
    def _spam(tid):
        for i in range(40):
            common.emit('ping', tid=tid, seq=i, text='中文事件载荷' * 4)
    threads = [threading.Thread(target=_spam, args=(t,)) for t in range(4)]
    for t in threads: t.start()
    for t in threads: t.join()
finally:
    sys.stdout = orig_stdout
lines = [ln for ln in buf.getvalue().splitlines() if ln.strip()]
assert len(lines) == 160, len(lines)
for ln in lines:
    assert ln.startswith('EVENT '), ln
    parsed = json.loads(ln[6:])
    assert parsed['event'] == 'ping'

# 2. P0-3: set_enabled(False, reset=True) 等待在途 step() 结束，且 step() 末尾复核丢弃停用帧结果
entered_step = threading.Event()
release_step = threading.Event()
watch_events = []
bounds = {'left': 0, 'top': 0, 'right': 3840, 'bottom': 2160}
fake_card_a = {
    'cardRegion': {'x': 600, 'y': 500, 'width': 500, 'height': 300},
    'trayRegion': {'x': 560, 'y': 810, 'width': 580, 'height': 140},
    'center': {'x': 850, 'y': 650},
    'currencyBottomY': 910,
    'iconSize': 64,
    'rarity': 'rare',
    'currencyKeys': ['chaos'],
}
fake_card_b = {
    'cardRegion': {'x': 2200, 'y': 520, 'width': 500, 'height': 300},
    'trayRegion': {'x': 2160, 'y': 830, 'width': 580, 'height': 140},
    'center': {'x': 2450, 'y': 670},
    'currencyBottomY': 930,
    'iconSize': 64,
    'rarity': 'rare',
    'currencyKeys': ['chaos'],
}
blocking_once = {'active': True}
def _detector(frame, **kw):
    if blocking_once['active']:
        blocking_once['active'] = False
        entered_step.set()
        release_step.wait(timeout=2.0)
    return [fake_card_a, fake_card_b]

watcher = r.MechanicCardWatcher(
    emit_fn=lambda ev, **kw: watch_events.append((ev, kw)),
    foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
    poe2_checker=lambda: (False, ''),
    frame_capturer=lambda rect, grabber=None: np.zeros((32, 32, 3), dtype=np.uint8),
    card_detector=_detector,
    idle_interval_sec=0.1,
    track_interval_sec=0.05,
)
watcher.set_enabled(True)
assert entered_step.wait(timeout=2.0), 'watcher thread did not enter step()'
disable_done = threading.Event()
def _disable():
    watcher.set_enabled(False, reset=True)
    disable_done.set()
t_dis = threading.Thread(target=_disable)
t_dis.start()
time.sleep(0.04)
assert not disable_done.is_set(), 'set_enabled(False) 必须等待在途 step() 退出'
release_step.set()
t_dis.join(timeout=2.0)
assert disable_done.is_set()
assert watcher.tracks == [], '停用后 tracks 必须保持清空'
assert all(len(kw.get('cards') or []) == 0 for _, kw in watch_events), f'在途停用帧不得发射非空残影: {watch_events}'
watcher.stop()

# 3. P1-1: 双卡同屏 pause + resume(clear_tracks=False) 无条件清空 _last_emitted_sig，首帧立即补发完整双卡
resume_events = []
watcher2 = r.MechanicCardWatcher(
    emit_fn=lambda ev, **kw: resume_events.append((ev, kw)),
    foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
    poe2_checker=lambda: (False, ''),
    frame_capturer=lambda rect, grabber=None: np.zeros((32, 32, 3), dtype=np.uint8),
    card_detector=lambda frame, **kw: [fake_card_a, fake_card_b],
)
for _ in range(3):
    watcher2.step()
assert len(resume_events) == 1 and len(resume_events[-1][1]['cards']) == 2
# 原地未移动镜头再跑一次，正常去重不重复发射
watcher2.step()
assert len(resume_events) == 1
# 模拟洗完其中一张后 pause -> resume(clear_tracks=False) -> 首帧必补发双卡恢复另一张卡片按钮
watcher2.pause()
watcher2.resume(clear_tracks=False, cooldown_sec=0.0)
assert watcher2._last_emitted_sig == ''
watcher2.step()
assert len(resume_events) == 2 and len(resume_events[-1][1]['cards']) == 2, resume_events

# 4. P1-3: 4K 暗黑背景普通白卡 + 中文 3 字未鉴定卡 + 同 ROI 干扰框 + 4K 亮/暗无卡耗时 < 15ms
templates = v.load_currency_templates()
icon_map = {k: art for k, _name, art in templates}

def paste_rgba(canvas, rgba, x, y, size):
    w = max(8, int(round(size * rgba.shape[1] / rgba.shape[0])))
    scaled = cv2.resize(rgba, (w, size), interpolation=cv2.INTER_AREA)
    alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
    roi = canvas[y:y+size, x:x+w].astype(np.float32)
    canvas[y:y+size, x:x+w] = np.clip(scaled[:, :, :3].astype(np.float32) * alpha + roi * (1.0 - alpha), 0, 255).astype(np.uint8)

# 4a. 4K 全暗黑背景普通白卡（零红蓝字，仅白字守卫行 + alchemy/scouring 槽）
white_dark = np.full((2160, 3840, 3), (14, 16, 18), dtype=np.uint8)
cx, top_y, card_w, hdr_h, body_h = 1600, 620, 560, 64, 160
x1, x2 = cx - card_w // 2, cx + card_w // 2
by1, by2 = top_y + hdr_h, top_y + hdr_h + body_h
white_dark[top_y:by1, x1:x2] = (52, 52, 54)
cv2.rectangle(white_dark, (x1, top_y), (x2, top_y + 4), (195, 195, 195), -1)
cv2.rectangle(white_dark, (x1, by1 - 4), (x2, by1), (195, 195, 195), -1)
cv2.rectangle(white_dark, (x1 + 8, top_y + 8), (x1 + 52, by1 - 8), (165, 165, 165), -1)
cv2.rectangle(white_dark, (x2 - 52, top_y + 8), (x2 - 8, by1 - 8), (165, 165, 165), -1)
cv2.putText(white_dark, 'STRONGBOX', (x1 + 155, top_y + 44), cv2.FONT_HERSHEY_SIMPLEX, 1.1, (220, 220, 220), 3, cv2.LINE_AA)
white_dark[by1:by2, x1:x2] = (8, 8, 10)
cv2.putText(white_dark, 'Guarded by packs of Monsters', (x1 + 70, by1 + 78), cv2.FONT_HERSHEY_SIMPLEX, 0.85, (215, 215, 215), 2, cv2.LINE_AA)
tray_y = by2 + 18
for idx, key in enumerate(('alchemy', 'scouring')):
    sx = cx - 90 + idx * 108
    cv2.rectangle(white_dark, (sx - 10, tray_y - 10), (sx + 82, tray_y + 82), (16, 16, 18), -1)
    paste_rgba(white_dark, icon_map[key], sx, tray_y, 72)
white_cards = v.detect_watchable_mechanic_cards(white_dark, max_cards=2)
assert len(white_cards) == 1 and white_cards[0]['rarity'] == 'normal', white_cards

# 4b. 4K 全暗黑背景中文 3 字「未鉴定」（92px 宽红字）+ 知识卷轴槽
unid_dark = np.full((2160, 3840, 3), (14, 16, 18), dtype=np.uint8)
unid_dark[top_y:by1, x1:x2] = (18, 42, 68)
cv2.rectangle(unid_dark, (x1, top_y), (x2, top_y + 4), (58, 168, 224), -1)
cv2.rectangle(unid_dark, (x1, by1 - 4), (x2, by1), (58, 168, 224), -1)
cv2.rectangle(unid_dark, (x1 + 10, top_y + 10), (x1 + 60, by1 - 10), (50, 155, 215), -1)
cv2.rectangle(unid_dark, (x2 - 60, top_y + 10), (x2 - 10, by1 - 10), (50, 155, 215), -1)
cv2.putText(unid_dark, 'RARE BOX', (x1 + 165, top_y + 44), cv2.FONT_HERSHEY_SIMPLEX, 1.1, (115, 245, 255), 3, cv2.LINE_AA)
unid_dark[by1:by2, x1:x2] = (8, 8, 10)
cv2.rectangle(unid_dark, (cx - 46, by1 + 64), (cx - 22, by1 + 92), (35, 35, 215), 3)
cv2.rectangle(unid_dark, (cx - 12, by1 + 64), (cx + 12, by1 + 92), (35, 35, 215), 3)
cv2.rectangle(unid_dark, (cx + 22, by1 + 64), (cx + 46, by1 + 92), (35, 35, 215), 3)
sx = cx - 36
cv2.rectangle(unid_dark, (sx - 10, tray_y - 10), (sx + 82, tray_y + 82), (16, 16, 18), -1)
paste_rgba(unid_dark, icon_map['wisdom'], sx, tray_y, 72)
unid_cards = v.detect_watchable_mechanic_cards(unid_dark, max_cards=2)
assert len(unid_cards) == 1 and 'wisdom' in unid_cards[0]['currencyKeys'], unid_cards

# 4c. 同 ROI 高分无通货槽干扰框 + 双张有效玩法卡不被挤占
crowd = np.full((2160, 3840, 3), 72, dtype=np.uint8)
def draw_rare_card(canvas, cx_i, top_i, with_tray, lines_n=3):
    w_i, hh_i, bh_i = 540, 66, 260
    lx1, lx2 = cx_i - w_i // 2, cx_i + w_i // 2
    lby1, lby2 = top_i + hh_i, top_i + hh_i + bh_i
    canvas[top_i:lby1, lx1:lx2] = (18, 42, 68)
    cv2.rectangle(canvas, (lx1, top_i), (lx2, top_i + 4), (58, 168, 224), -1)
    cv2.rectangle(canvas, (lx1, lby1 - 4), (lx2, lby1), (58, 168, 224), -1)
    cv2.rectangle(canvas, (lx1 + 10, top_i + 10), (lx1 + 60, lby1 - 10), (50, 155, 215), -1)
    cv2.rectangle(canvas, (lx2 - 60, top_i + 10), (lx2 - 10, lby1 - 10), (50, 155, 215), -1)
    cv2.putText(canvas, 'HARVEST ROOT', (lx1 + 130, top_i + 46), cv2.FONT_HERSHEY_SIMPLEX, 1.1, (115, 245, 255), 3, cv2.LINE_AA)
    canvas[lby1:lby2, lx1:lx2] = (8, 8, 10)
    for i in range(lines_n):
        cv2.putText(canvas, '85% increased Sacred Fauna spawn rate', (lx1 + 36, lby1 + 52 + i * 52), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (255, 136, 136), 2, cv2.LINE_AA)
    if with_tray:
        ty = lby2 + 18
        for idx, k in enumerate(('alchemy', 'scouring', 'chaos')):
            sx_i = cx_i - 135 + idx * 100
            cv2.rectangle(canvas, (sx_i - 10, ty - 10), (sx_i + 82, ty + 82), (16, 16, 18), -1)
            paste_rgba(canvas, icon_map[k], sx_i, ty, 72)

draw_rare_card(crowd, 1050, 560, with_tray=True, lines_n=3)
draw_rare_card(crowd, 1640, 560, with_tray=False, lines_n=4)
draw_rare_card(crowd, 2230, 560, with_tray=True, lines_n=3)
crowd_cards = v.detect_watchable_mechanic_cards(crowd, max_cards=2)
assert len(crowd_cards) == 2, crowd_cards

# 4d. 4K 无卡亮图 & 4K 无卡暗图粗筛耗时均 < 15ms
rng = np.random.default_rng(19)
bright_empty = rng.integers(60, 185, (2160, 3840, 3), dtype=np.uint8)
dark_empty = rng.integers(5, 34, (2160, 3840, 3), dtype=np.uint8)
v.fast_screen_has_card_candidate(bright_empty)
times = {}
for label, frame in (('bright_empty', bright_empty), ('dark_empty', dark_empty)):
    t0 = time.perf_counter()
    for _ in range(5):
        assert v.detect_watchable_mechanic_cards(frame) == []
    avg_ms = (time.perf_counter() - t0) * 1000.0 / 5.0
    assert avg_ms < 15.0, f'{label} 耗时超限: {avg_ms:.2f}ms'
    times[label] = round(avg_ms, 2)

print(json.dumps({'ok': True, 'times': times}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyRegression], { encoding: 'utf8', timeout: 45000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
  assert.ok(parsed.times.bright_empty < 15.0)
  assert.ok(parsed.times.dark_empty < 15.0)
})

test('自动洗词悬浮按钮回归：win32 hide->showInactive 恢复可点击顺序、4K 175% DPI 尺寸钳制不反复 setBounds、瞬时漏检保活点击锚点与失败反馈', async () => {
  const scaleFactor = 1.75
  const screenApi = {
    getPrimaryDisplay: () => ({
      bounds: { x: 0, y: 0, width: 2195, height: 1235 },
      workArea: { x: 0, y: 0, width: 2195, height: 1187 },
      scaleFactor
    }),
    screenToDipRect: (_win, rect) => ({
      x: Math.round(rect.x / scaleFactor),
      y: Math.round(rect.y / scaleFactor),
      width: Math.max(1, Math.round(rect.width / scaleFactor)),
      height: Math.max(1, Math.round(rect.height / scaleFactor))
    })
  }

  let fakeNow = 10000
  const createdWindows = []
  class DpiClampedCardWindow extends EventEmitter {
    constructor(options = {}) {
      super()
      this.options = options
      this.title = options.title || ''
      this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: 121, height: 37 }
      this.visible = Boolean(options.show)
      this.destroyed = false
      this.ops = []
      this.setBoundsCalls = []
      this.ignoreMouseCalls = []
      this.webContents = Object.assign(new EventEmitter(), {
        isLoadingMainFrame: () => false,
        send: () => {}
      })
      createdWindows.push(this)
    }
    setTitle(v) { this.title = v }
    getTitle() { return this.title }
    setAlwaysOnTop() {}
    setFocusable() {}
    setContentProtection() {}
    setIgnoreMouseEvents(...args) { this.ignoreMouseCalls.push(args) }
    // 模拟 Windows 4K 175% DPI 下 Electron getBounds() 始终返回 OS 钳制后的 121×37 DIP
    getBounds() { return { x: this.bounds.x, y: this.bounds.y, width: 121, height: 37 } }
    setBounds(next) {
      this.bounds = { ...this.bounds, ...next }
      this.setBoundsCalls.push({ ...next, visibleAtCall: this.visible })
      this.ops.push({ op: 'setBounds', width: next.width, height: next.height, x: next.x, y: next.y, visible: this.visible })
    }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    show() { this.visible = true; this.ops.push({ op: 'show' }) }
    showInactive() { this.visible = true; this.ops.push({ op: 'showInactive' }) }
    hide() { this.visible = false; this.ops.push({ op: 'hide' }) }
    loadURL() { return Promise.resolve() }
    loadFile() { return Promise.resolve() }
    close() { this.destroyed = true; this.visible = false; this.emit('closed') }
  }

  const cardOverlay = new MechanicCardOverlayManager({
    BrowserWindowClass: DpiClampedCardWindow,
    screenApi,
    platform: 'win32',
    readyFallbackMs: 0,
    transientTargetTtlMs: 2000,
    now: () => fakeNow
  })
  cardOverlay.setEnabled(true)

  const winBounds4k = { left: 0, top: 0, right: 3840, bottom: 2160 }
  const card = {
    trackId: 77,
    cardScreenRegion: { left: 2680, top: 820, width: 540, height: 390 },
    trayScreenRegion: { left: 2620, top: 1210, width: 660, height: 110 },
    currencyBottomScreenY: 1308,
    anchor: { x: 2950, y: 1015 },
    rarity: 'rare'
  }

  cardOverlay.updateDetectedCards({ cards: [card], windowBounds: winBounds4k, foreground: true })
  const win = createdWindows[0]
  cardOverlay.markRendererReady(win.webContents, 0)
  assert.equal(win.isVisible(), true)
  assert.equal(win.ignoreMouseCalls.length, 0, '严禁调用 setIgnoreMouseEvents')

  // 1. 隐藏后再显示：win32 必须先在隐藏态预宽 1 DIP -> showInactive() -> 可见态立刻落回目标 bounds 触发 WM_SIZE 恢复子窗口
  win.ops.length = 0
  cardOverlay.updateDetectedCards({ cards: [], windowBounds: winBounds4k, foreground: true })
  assert.equal(win.isVisible(), false)
  // 瞬时漏检期间（TTL 内且游戏仍在前端），点击目标锚点必须保活不落空
  const transientTarget = cardOverlay.getSlotActionTarget(0)
  assert.deepEqual(transientTarget.anchor, { x: 2950, y: 1015 }, '瞬时漏检窗口内应保留最近点击锚点')
  assert.equal(transientTarget.trackId, 77)

  cardOverlay.updateDetectedCards({ cards: [card], windowBounds: winBounds4k, foreground: true })
  assert.equal(win.isVisible(), true)
  const hideIdx = win.ops.findIndex(item => item.op === 'hide')
  const showIdx = win.ops.findIndex(item => item.op === 'showInactive')
  assert.ok(hideIdx >= 0 && showIdx > hideIdx)
  const preShowSet = win.ops[showIdx - 1]
  const postShowSet = win.ops[showIdx + 1]
  assert.equal(preShowSet.op, 'setBounds')
  assert.equal(preShowSet.visible, false)
  assert.equal(preShowSet.width, MECHANIC_CARD_BUTTON_SIZE.width + 1, 'showInactive 前应隐藏态预宽 1 DIP')
  assert.equal(postShowSet.op, 'setBounds')
  assert.equal(postShowSet.visible, true)
  assert.equal(postShowSet.width, MECHANIC_CARD_BUTTON_SIZE.width, 'showInactive 后应立刻落回精确目标宽度触发可见态 WM_SIZE')
  assert.equal(postShowSet.height, MECHANIC_CARD_BUTTON_SIZE.height)

  // 2. 4K 175% DPI 下 win.getBounds() 返回 121×37 时，卡片未移动或 1~2px 抖动绝不能重复调用 setBounds
  const callsAfterShow = win.setBoundsCalls.length
  for (let i = 0; i < 5; i += 1) {
    cardOverlay.updateDetectedCards({
      cards: [{ ...card, cardScreenRegion: { ...card.cardScreenRegion, left: card.cardScreenRegion.left + (i % 2) } }],
      windowBounds: winBounds4k,
      foreground: true
    })
  }
  assert.equal(win.setBoundsCalls.length, callsAfterShow, '4K 175% DPI 尺寸钳制差值不得导致重复 setBounds')

  // 超过 12 DIP 死区时仍正常更新位置（仅更新一次，4K 175% DPI 下 28px = 16 DIP）
  cardOverlay.updateDetectedCards({
    cards: [{ ...card, cardScreenRegion: { ...card.cardScreenRegion, left: card.cardScreenRegion.left + 28 } }],
    windowBounds: winBounds4k,
    foreground: true
  })
  assert.equal(win.setBoundsCalls.length, callsAfterShow + 1, '超过死区位移后应正常更新位置')

  // 3. TTL 过期或切出游戏前台后，缓存锚点立即失效避免误点
  cardOverlay.updateDetectedCards({ cards: [], windowBounds: winBounds4k, foreground: true })
  fakeNow += 2500
  assert.equal(cardOverlay.getSlotActionTarget(0).anchor, null, '超过 TTL 后瞬时锚点应失效')

  cardOverlay.updateDetectedCards({ cards: [card], windowBounds: winBounds4k, foreground: true })
  cardOverlay.setGameForeground(false)
  assert.equal(cardOverlay.getSlotActionTarget(0).anchor, null, '游戏失焦后应立即清空锚点')

  // 4. 校验前端按钮视图具备 pointerup/click 兜底与失败显式提示（不静默吞错）
  const overlaySrc = readRepo('src/domains/combat/MechanicCardOverlayView.vue')
  assert.match(overlaySrc, /@pointerdown\.stop\.prevent="handlePointerDown"/)
  assert.match(overlaySrc, /@pointerup\.stop\.prevent="handlePointerUp"/)
  assert.match(overlaySrc, /@click\.stop\.prevent="handleClick"/)
  assert.match(overlaySrc, /extractResultError/)
  assert.match(overlaySrc, /showInlineError/)

  cardOverlay.close()
})

test('玩法卡片按钮稳定化：增大尺寸与远离通货槽、鼠标热区冻结位置与显隐、按钮矩形内 260ms 防误触且不拦停机', async () => {
  assert.deepEqual(MECHANIC_CARD_BUTTON_SIZE, { width: 146, height: 42 })
  assert.ok(MECHANIC_CARD_BUTTON_GAP_DIP >= 16, '按钮需与通货图标保持明显间距')
  assert.ok(MECHANIC_CARD_CLICK_GUARD_MS > 0 && MECHANIC_CARD_CLICK_GUARD_MS <= 300, '防误触保护期需 <= 300ms')

  const scaleFactor = 1.75
  const cursorDip = { x: 10, y: 10 }
  const screenApi = {
    getPrimaryDisplay: () => ({
      bounds: { x: 0, y: 0, width: 2195, height: 1235 },
      workArea: { x: 0, y: 0, width: 2195, height: 1187 },
      scaleFactor
    }),
    screenToDipRect: (_win, rect) => ({
      x: Math.round(rect.x / scaleFactor),
      y: Math.round(rect.y / scaleFactor),
      width: Math.max(1, Math.round(rect.width / scaleFactor)),
      height: Math.max(1, Math.round(rect.height / scaleFactor))
    }),
    getCursorScreenPoint: () => ({ ...cursorDip })
  }

  let fakeNow = 20000
  const createdWindows = []
  class GuardedCardWindow extends EventEmitter {
    constructor(options = {}) {
      super()
      this.options = options
      this.title = options.title || ''
      this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 146, height: options.height ?? 42 }
      this.visible = Boolean(options.show)
      this.destroyed = false
      this.setBoundsCalls = []
      this.ignoreMouseCalls = []
      this.sentMessages = []
      this.webContents = Object.assign(new EventEmitter(), {
        isLoadingMainFrame: () => false,
        send: (channel, data) => this.sentMessages.push({ channel, data })
      })
      createdWindows.push(this)
    }
    setTitle(v) { this.title = v }
    getTitle() { return this.title }
    setAlwaysOnTop() {}
    setFocusable() {}
    setContentProtection() {}
    setIgnoreMouseEvents(...args) { this.ignoreMouseCalls.push(args) }
    getBounds() { return { ...this.bounds } }
    setBounds(next) { this.bounds = { ...this.bounds, ...next }; this.setBoundsCalls.push({ ...next }) }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    loadURL() { return Promise.resolve() }
    loadFile() { return Promise.resolve() }
    close() { this.destroyed = true; this.visible = false; this.emit('closed') }
  }

  const cardOverlay = new MechanicCardOverlayManager({
    BrowserWindowClass: GuardedCardWindow,
    screenApi,
    platform: 'win32',
    readyFallbackMs: 0,
    now: () => fakeNow
  })
  cardOverlay.setEnabled(true)

  const winBounds4k = { left: 0, top: 0, right: 3840, bottom: 2160 }
  const card = {
    trackId: 88,
    cardScreenRegion: { left: 1226, top: 582, width: 596, height: 148 },
    trayScreenRegion: { left: 1166, top: 717, width: 716, height: 212 },
    currencyBottomScreenY: 829,
    anchor: { x: 1524, y: 656 },
    rarity: 'normal'
  }

  // 1. 4K 175% DPI 按钮位置：居中于卡片，距通货底边至少 MECHANIC_CARD_BUTTON_GAP_DIP (18 DIP)
  const expectedDip = computeCardButtonDipBounds(card, winBounds4k, screenApi, 'win32')
  const currencyBottomDip = Math.round(829 / scaleFactor)
  assert.equal(expectedDip.width, 146)
  assert.equal(expectedDip.height, 42)
  assert.ok(expectedDip.y >= currencyBottomDip + MECHANIC_CARD_BUTTON_GAP_DIP, '按钮必须远离通货图标')

  cardOverlay.updateDetectedCards({ cards: [card], windowBounds: winBounds4k, foreground: true })
  const win = createdWindows[0]
  cardOverlay.markRendererReady(win.webContents, 0)
  assert.equal(win.isVisible(), true)
  assert.equal(win.ignoreMouseCalls.length, 0, '严禁调用 setIgnoreMouseEvents')

  // 2. 按钮刚显示 260ms 内，点击被防误触吸收（不启动洗词，也不弹错误提示）
  const written = []
  const feedbackEvents = []
  const manager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    cardOverlay,
    feedbackOverlay: { showForStatus: p => feedbackEvents.push(p), clearHighlights: () => {} },
    resolveScriptPath: () => 'fake.py',
    spawnOperation: () => {
      const child = Object.assign(new EventEmitter(), {
        pid: 90123,
        killed: false,
        exitCode: null,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: {
          destroyed: false,
          write: chunk => {
            for (const line of String(chunk).split('\n').filter(Boolean)) written.push(JSON.parse(line))
          }
        },
        kill: () => { child.killed = true; child.exitCode = 0; child.emit('close', 0) }
      })
      setTimeout(() => child.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 5)
      return child
    }
  })
  const cfg = createDefaultMechanicRollerConfig('cn')
  cfg.enabled = true
  cfg.autoDetectCardButton = true
  manager.syncRuntimeConfig({ enabled: true, autoDetectCardButton: true, config: cfg, preset: cfg.presets[0] })

  assert.equal(cardOverlay.isSlotClickGuarded(0), true)
  const guardedRes = await manager.handleCardOverlayClick({ slotIndex: 0 })
  assert.equal(guardedRes.success, false)
  assert.equal(guardedRes.guarded, true)
  assert.equal(guardedRes.cancelled, true)
  assert.equal(written.some(c => c.cmd === 'roll'), false, '防误触期内不得启动洗词')
  assert.equal(feedbackEvents.length, 0, '防误触吸收点击不应弹出错误提示')

  // 3. 鼠标靠近按钮或卡片时：即使收到空 cards 或位移更新，均冻结显隐与位置
  fakeNow += MECHANIC_CARD_CLICK_GUARD_MS + 20
  assert.equal(cardOverlay.isSlotClickGuarded(0), false)
  cursorDip.x = expectedDip.x + 70
  cursorDip.y = expectedDip.y + 18
  const boundsCallsBeforeFreeze = win.setBoundsCalls.length
  cardOverlay.updateDetectedCards({ cards: [], windowBounds: winBounds4k, foreground: true })
  assert.equal(win.isVisible(), true, '鼠标靠近按钮时收到瞬时漏检必须冻结显示不消失')
  cardOverlay.updateDetectedCards({
    cards: [{ ...card, cardScreenRegion: { ...card.cardScreenRegion, left: card.cardScreenRegion.left + 120 } }],
    windowBounds: winBounds4k,
    foreground: true
  })
  assert.equal(win.setBoundsCalls.length, boundsCallsBeforeFreeze, '鼠标靠近按钮时必须冻结位置不跳动')

  // 鼠标离开卡片与按钮后，正常响应大幅移动并重新触发 260ms 防误触保护
  cursorDip.x = 10
  cursorDip.y = 10
  cardOverlay.updateDetectedCards({
    cards: [{ ...card, cardScreenRegion: { ...card.cardScreenRegion, left: card.cardScreenRegion.left + 120 } }],
    windowBounds: winBounds4k,
    foreground: true
  })
  assert.equal(win.setBoundsCalls.length, boundsCallsBeforeFreeze + 1, '鼠标离开后大幅位移应正常更新')
  assert.equal(cardOverlay.isSlotClickGuarded(0), true, '按钮刚发生位置移动后应触发 260ms 防误触保护')

  // 超过 260ms 后点击正常开洗，运行态点击立即停机不受防误触影响
  fakeNow += MECHANIC_CARD_CLICK_GUARD_MS + 10
  const startRes = await manager.handleCardOverlayClick({ slotIndex: 0 })
  assert.equal(startRes.success, true)
  assert.equal(cardOverlay.isSlotClickGuarded(0), false, '运行态永不拦截停机按钮点击')

  // 游戏失焦即使鼠标停在按钮上也必须立即隐藏
  cursorDip.x = win.bounds.x + 40
  cursorDip.y = win.bounds.y + 20
  cardOverlay.setRollingState({ running: false, autoTriggered: false })
  cardOverlay.updateDetectedCards({ cards: [], windowBounds: winBounds4k, foreground: false })
  assert.equal(win.isVisible(), false, '游戏失焦时不得因鼠标冻结残留按钮')

  await manager.cleanup()
  cardOverlay.close()
})

test('Python 侧复杂亮沙地单行卡片抗截断/防删正文与 Watcher 位置锁定、双帧确认、鼠标冻结回归', () => {
  const pyCheck = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/scripts'))})
import cv2, numpy as np
import map_mechanic_vision as v
import map_mechanic_roller as r

templates = v.load_currency_templates()
icon_map = {k: art for k, _name, art in templates}

def paste_rgba(canvas, rgba, x, y, size):
    w = max(8, int(round(size * rgba.shape[1] / rgba.shape[0])))
    scaled = cv2.resize(rgba, (w, size), interpolation=cv2.INTER_AREA)
    alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
    roi = canvas[y:y+size, x:x+w].astype(np.float32)
    canvas[y:y+size, x:x+w] = np.clip(scaled[:, :, :3].astype(np.float32) * alpha + roi * (1.0 - alpha), 0, 255).astype(np.uint8)

# 1. 构造 4K 亮沙地 + 蓝色小地图线/技能特效 + 1行蓝字白卡（还原“原始根须 / 由神圣动物守卫”复杂场景）
sand = np.full((2160, 3840, 3), (72, 118, 152), dtype=np.uint8)
# 卡片左侧与下方叠加亮蓝小地图轮廓线和沙地高光块（此前会触发半卡截断与 is_tray_tail 误删唯一正文行）
cv2.polylines(sand, [np.array([[1040, 620], [1130, 520], [1280, 790], [1160, 960]], dtype=np.int32)], False, (235, 165, 115), 5)
cv2.rectangle(sand, (1240, 735), (1810, 860), (96, 142, 178), -1)

x1, y1, card_w, hdr_h, body_h = 1230, 580, 592, 64, 86
x2 = x1 + card_w
by1 = y1 + hdr_h
by2 = by1 + body_h
sand[y1:by1, x1:x2] = (54, 54, 58)
cv2.rectangle(sand, (x1, y1), (x2, y1 + 4), (195, 195, 200), -1)
cv2.rectangle(sand, (x1, by1 - 4), (x2, by1), (195, 195, 200), -1)
cv2.rectangle(sand, (x1 + 10, y1 + 10), (x1 + 54, by1 - 10), (165, 165, 170), -1)
cv2.rectangle(sand, (x2 - 54, y1 + 10), (x2 - 10, by1 - 10), (165, 165, 170), -1)
cv2.putText(sand, 'PRIMAL ROOTS', (x1 + 165, y1 + 44), cv2.FONT_HERSHEY_SIMPLEX, 1.05, (220, 220, 225), 3, cv2.LINE_AA)
# 半透明黑底（亮沙地透底后亮度约 34~42）+ 单行蓝字守卫行
sand[by1:by2, x1:x2] = (34, 34, 38)
cv2.rectangle(sand, (x1, by2 - 2), (x2, by2), (120, 120, 128), -1)
cv2.putText(sand, 'Guarded by Sacred Fauna', (x1 + 115, by1 + 54), cv2.FONT_HERSHEY_SIMPLEX, 0.92, (255, 145, 145), 2, cv2.LINE_AA)
# 单枚点金石通货槽
orb_x = (x1 + x2) // 2 - 38
orb_y = by2 + 16
cv2.rectangle(sand, (orb_x - 10, orb_y - 10), (orb_x + 86, orb_y + 86), (14, 14, 16), -1)
paste_rgba(sand, icon_map['alchemy'], orb_x, orb_y, 76)

cards_pre = v.detect_watchable_mechanic_cards(sand, use_fast_prefilter=True)
cards_full = v.detect_watchable_mechanic_cards(sand, use_fast_prefilter=False)
assert len(cards_pre) == 1 and len(cards_full) == 1, (cards_pre, cards_full)
assert abs(cards_pre[0]['cardRegion']['width'] - card_w) <= 32, f'不得截断半卡: {cards_pre[0]}'
assert abs(cards_pre[0]['center']['x'] - cards_full[0]['center']['x']) <= 18, (cards_pre[0], cards_full[0])

# 叠加 +6 亮度漂移（模拟技能光晕透底）仍稳定检出
sand_bright = np.clip(sand.astype(np.int16) + 6, 0, 255).astype(np.uint8)
cards_bright = v.detect_watchable_mechanic_cards(sand_bright, use_fast_prefilter=True)
assert len(cards_bright) == 1, cards_bright

# 2. MechanicCardWatcher：小幅漂移锁定、单帧异常跳变拦截、双帧确认才移动、鼠标热区冻结显隐与位置
bounds = {'left': 0, 'top': 0, 'right': 3840, 'bottom': 2160}
base_card = cards_pre[0]
def shift_card(c, dx, dy=0):
    return {
        **c,
        'cardRegion': {**c['cardRegion'], 'x': c['cardRegion']['x'] + dx, 'y': c['cardRegion']['y'] + dy},
        'trayRegion': {**c['trayRegion'], 'x': c['trayRegion']['x'] + dx, 'y': c['trayRegion']['y'] + dy},
        'center': {'x': c['center']['x'] + dx, 'y': c['center']['y'] + dy},
        'currencyBottomY': c['currencyBottomY'] + dy,
    }

events = []
cursor_state = {'pos': (80, 80)}
det_state = {'cards': [base_card]}
watcher = r.MechanicCardWatcher(
    emit_fn=lambda ev, **kw: events.append((ev, kw)),
    foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
    poe2_checker=lambda: (False, ''),
    frame_capturer=lambda rect, grabber=None: np.zeros((rect['height'], rect['width'], 3), dtype=np.uint8),
    card_detector=lambda frame, **kw: list(det_state['cards']),
    cursor_getter=lambda: cursor_state['pos'],
)
# 需连续 3 帧同一位置一致才晋升显示（1~2 帧偶发误检绝不弹按钮）
watcher.step()
watcher.step()
assert len(events) == 0 and len(watcher.tracks) == 0
watcher.step()
assert len(events) == 1
orig_anchor_x = events[-1][1]['cards'][0]['anchor']['x']

# 2a. 小幅 14px 漂移（4K 下小于 24px 死区）-> 位置锁定，不发新 IPC
det_state['cards'] = [shift_card(base_card, 14, 6)]
watcher.step()
assert len(events) == 1 and watcher.tracks[0]['card']['center']['x'] == base_card['center']['x']

# 2b. 单帧 90px 异常跳变后下一帧恢复 -> 不移动按钮
det_state['cards'] = [shift_card(base_card, 90, 0)]
watcher.step()
assert len(events) == 1 and watcher.tracks[0]['card']['center']['x'] == base_card['center']['x']
det_state['cards'] = [base_card]
watcher.step()
assert len(events) == 1

# 2c. 连续 2 帧一致大幅移动（真实镜头移动）-> 第 2 帧确认并更新
moved_card = shift_card(base_card, 110, 0)
det_state['cards'] = [moved_card]
watcher.step()
assert len(events) == 1
watcher.step()
assert len(events) == 2 and events[-1][1]['cards'][0]['anchor']['x'] == orig_anchor_x + 110

# 2d. 鼠标移到卡片/通货槽/按钮附近 -> 冻结显示与位置（连续 8 帧漏检不隐藏、位移不跳动）
cursor_state['pos'] = (moved_card['center']['x'], moved_card['currencyBottomY'] + 45)
det_state['cards'] = []
for _ in range(8):
    watcher.step()
assert len(watcher.tracks) == 1 and len(events) == 2, '鼠标热区内漏检不得隐藏按钮'
det_state['cards'] = [shift_card(moved_card, 140, 0)]
watcher.step()
watcher.step()
assert len(events) == 2 and watcher.tracks[0]['card']['center']['x'] == moved_card['center']['x'], '鼠标热区内不得移动按钮'

# 2e. 鼠标移开且卡片确实消失 -> 连续 5 帧漏检后正常隐藏
cursor_state['pos'] = (80, 80)
det_state['cards'] = []
for _ in range(4):
    watcher.step()
assert len(watcher.tracks) == 1
watcher.step()
assert len(watcher.tracks) == 0 and events[-1][1]['cards'] == []

print(json.dumps({'ok': True}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 30000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('Client.txt 区域门控：城镇/藏身处/兽园/读条禁用卡片监控并立即隐藏按钮，进图恢复且丢卡停机不残留按钮', async () => {
  // 1. 区域判定纯函数覆盖各类安全区、读条、掉线与战斗地图
  assert.equal(evaluateMechanicWatchAreaGate({ clientState: 'started', gameState: 'in-game', areaId: 'HideoutForest' }).allowed, false)
  assert.equal(evaluateMechanicWatchAreaGate({ clientState: 'started', gameState: 'in-game', areaId: '1_1_town' }).allowed, false)
  assert.equal(evaluateMechanicWatchAreaGate({ clientState: 'started', gameState: 'in-game', areaId: '2_11_endgame_town' }).allowed, false)
  assert.equal(evaluateMechanicWatchAreaGate({ clientState: 'started', gameState: 'in-game', areaId: 'HeistHub' }).allowed, false)
  assert.equal(evaluateMechanicWatchAreaGate({ clientState: 'started', gameState: 'in-game', areaId: 'Menagerie' }).allowed, false)
  assert.equal(evaluateMechanicWatchAreaGate({ clientState: 'started', gameState: 'in-game', areaId: 'SanctumFoyer' }).allowed, false)
  assert.equal(evaluateMechanicWatchAreaGate({ clientState: 'started', gameState: 'loading', areaId: 'MapWorldsDunes' }).allowed, false)
  assert.equal(evaluateMechanicWatchAreaGate({ clientState: 'started', gameState: 'disconnected', areaId: '' }).allowed, false)

  const dunesGate = evaluateMechanicWatchAreaGate({ clientState: 'started', gameState: 'in-game', areaId: 'MapWorldsDunes' })
  assert.equal(dunesGate.allowed, true)
  assert.equal(dunesGate.reason, 'map')
  assert.equal(evaluateMechanicWatchAreaGate({ clientState: 'started', gameState: 'in-game', areaId: 'VaalSideArea' }).allowed, true)
  // 未配置日志或暂未识别区域时放行，由视觉多帧硬结构校验守护
  assert.equal(evaluateMechanicWatchAreaGate({ clientState: 'stopped', gameState: 'unknown', areaId: '' }).allowed, true)
  assert.equal(evaluateMechanicWatchAreaGate({ clientState: 'started', gameState: 'unknown', areaId: '' }).allowed, true)

  // 2. MapMechanicRollerManager 联动：安全区停扫 + 拦截迟到 cards_detected + 进图恢复 + card_lost 停机立即隐藏
  const written = []
  const overlayEnabledHistory = []
  const overlayUpdates = []
  const rollingStates = []
  let childRef = null
  const manager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    cardOverlay: {
      setEnabled: value => overlayEnabledHistory.push(Boolean(value)),
      updateDetectedCards: payload => overlayUpdates.push(payload),
      setRollingState: payload => rollingStates.push(payload),
      hideAll: () => {},
      close: () => {}
    },
    resolveScriptPath: () => 'fake.py',
    spawnOperation: () => {
      const child = Object.assign(new EventEmitter(), {
        pid: 93210,
        killed: false,
        exitCode: null,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: {
          destroyed: false,
          write: chunk => {
            for (const line of String(chunk).split('\n').filter(Boolean)) written.push(JSON.parse(line))
          }
        },
        kill: () => { child.killed = true; child.exitCode = 0; child.emit('close', 0) }
      })
      childRef = child
      setTimeout(() => child.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 5)
      return child
    }
  })

  await manager.ensureWorker()
  const cfg = createDefaultMechanicRollerConfig('cn')
  cfg.enabled = true
  cfg.autoDetectCardButton = true
  const syncInMap = manager.syncRuntimeConfig({ enabled: true, autoDetectCardButton: true, config: cfg, preset: cfg.presets[0] })
  assert.equal(syncInMap.watchEnabled, true)
  assert.equal(written.at(-1).cmd, 'set_watch')
  assert.equal(written.at(-1).enabled, true)

  // 回到藏身处：立即停扫（reset: true）+ 禁用卡片浮窗 + 拦截迟到 cards_detected
  const hideoutRes = manager.setAreaWatchAllowed(false, { reason: 'hideout', areaId: 'HideoutForest', areaName: '苍翠藏身处' })
  assert.equal(hideoutRes.watchEnabled, false)
  assert.equal(overlayEnabledHistory.at(-1), false)
  assert.equal(written.at(-1).cmd, 'set_watch')
  assert.equal(written.at(-1).enabled, false)
  assert.equal(written.at(-1).reset, true)

  const beforeUpdates = overlayUpdates.length
  childRef.stdout.write(`EVENT ${JSON.stringify({ event: 'cards_detected', cards: [{ trackId: 1 }], foreground: true })}\n`)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(overlayUpdates.length, beforeUpdates, '安全区内不得透传迟到 cards_detected 弹出按钮')

  // 进入异界地图：自动恢复监控与浮窗
  const mapRes = manager.setAreaWatchAllowed(true, dunesGate)
  assert.equal(mapRes.watchEnabled, true)
  assert.equal(overlayEnabledHistory.at(-1), true)
  assert.equal(written.at(-1).cmd, 'set_watch')
  assert.equal(written.at(-1).enabled, true)

  childRef.stdout.write(`EVENT ${JSON.stringify({ event: 'cards_detected', cards: [{ trackId: 2 }], foreground: true })}\n`)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(overlayUpdates.length, beforeUpdates + 1, '进图后应正常透传已确认卡片')

  // 洗词因 card_lost 停止时，必须透传 hideImmediately: true 立即隐藏按钮避免幽灵残留
  manager.status = 'running'
  manager.rollCommandSent = true
  childRef.stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', stopCode: 'card_lost', reason: '目标卡片连续多轮未检测到，已自动停止', operations: 1 })}\n`)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(rollingStates.at(-1).running, false)
  assert.equal(rollingStates.at(-1).hideImmediately, true)

  await manager.cleanup()
})

test('Python 侧负样本零误检、红褐沙地三行未鉴定卡、双行金标 5 行词条抗截断及 Watcher 三帧确认回归', () => {
  const pyCheck = `
import json, sys, threading
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/scripts'))})
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
import map_mechanic_vision as v
import map_mechanic_roller as r

templates = v.load_currency_templates()
icon_map = {k: art for k, _name, art in templates}

def paste_rgba(canvas, rgba, x, y, size):
    w = max(8, int(round(size * rgba.shape[1] / rgba.shape[0])))
    scaled = cv2.resize(rgba, (w, size), interpolation=cv2.INTER_AREA)
    alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
    roi = canvas[y:y+size, x:x+w].astype(np.float32)
    canvas[y:y+size, x:x+w] = np.clip(scaled[:, :, :3].astype(np.float32) * alpha + roi * (1.0 - alpha), 0, 255).astype(np.uint8)

# 1. 构造红褐亮沙地背景（BGR=(55, 88, 152)，此前会误触发 red_text 与 solid_red_bar 导致卡片被拉宽并截断！）
H, W = 1080, 1920
sand_bg = np.full((H, W, 3), (55, 88, 152), dtype=np.uint8)
font_title = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 18)
font_body = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 16)

# 1a. 正样本 A：红褐沙地 + 魔法蓝单行标题 + 「由神圣动物守卫」+ 红色「未鉴定」+ 知识卷轴
unid_img = sand_bg.copy()
x1, y1, cw, hh, bh = 1280, 230, 270, 34, 78
x2, by1, by2 = x1 + cw, y1 + hh, y1 + hh + bh
unid_img[y1:by1, x1:x2] = (54, 34, 24)
cv2.rectangle(unid_img, (x1, y1), (x2, y1 + 3), (185, 118, 92), -1)
cv2.rectangle(unid_img, (x1, by1 - 3), (x2, by1), (185, 118, 92), -1)
cv2.rectangle(unid_img, (x1 + 6, y1 + 6), (x1 + 32, by1 - 6), (170, 110, 88), -1)
cv2.rectangle(unid_img, (x2 - 32, y1 + 6), (x2 - 6, by1 - 6), (170, 110, 88), -1)
unid_img[by1:by2, x1:x2] = (14, 14, 16)
pil = Image.fromarray(cv2.cvtColor(unid_img, cv2.COLOR_BGR2RGB))
draw = ImageDraw.Draw(pil)
draw.text((x1 + 98, y1 + 6), '鲜活根须', font=font_title, fill=(136, 136, 255))
draw.text((x1 + 78, by1 + 12), '由神圣动物守卫', font=font_body, fill=(136, 136, 255))
draw.text((x1 + 110, by1 + 46), '未鉴定', font=font_body, fill=(215, 42, 42))
unid_img = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)
orb_x, orb_y = (x1 + x2) // 2 - 20, by2 + 10
cv2.rectangle(unid_img, (orb_x - 6, orb_y - 6), (orb_x + 46, orb_y + 46), (14, 14, 16), -1)
paste_rgba(unid_img, icon_map['wisdom'], orb_x, orb_y, 38)

w_unid = v.detect_watchable_mechanic_cards(unid_img, max_cards=2)
assert len(w_unid) == 1 and w_unid[0]['rarity'] == 'magic' and 'wisdom' in w_unid[0]['currencyKeys'], w_unid
assert abs(w_unid[0]['cardRegion']['width'] - cw) <= 24, f'红褐沙地不得拉宽未鉴定卡片: {w_unid[0]}'

# 1b. 正样本 B：红褐沙地 + 双行金色标题「畸形 草木 / 鲜活根须」+ 5 行满宽蓝字词条 + 混沌石/重铸石
rare_img = sand_bg.copy()
rx1, ry1, rcw, rhh, rbh = 1220, 78, 336, 54, 162
rx2, rby1, rby2 = rx1 + rcw, ry1 + rhh, ry1 + rhh + rbh
rare_img[ry1:rby1, rx1:rx2] = (18, 42, 68)
cv2.rectangle(rare_img, (rx1, ry1), (rx2, ry1 + 3), (58, 168, 224), -1)
cv2.rectangle(rare_img, (rx1, rby1 - 3), (rx2, rby1), (58, 168, 224), -1)
cv2.rectangle(rare_img, (rx1 + 6, ry1 + 6), (rx1 + 38, rby1 - 6), (52, 155, 215), -1)
cv2.rectangle(rare_img, (rx2 - 38, ry1 + 6), (rx2 - 6, rby1 - 6), (52, 155, 215), -1)
rare_img[rby1:rby2, rx1:rx2] = (14, 14, 16)
pil_r = Image.fromarray(cv2.cvtColor(rare_img, cv2.COLOR_BGR2RGB))
draw_r = ImageDraw.Draw(pil_r)
draw_r.text((rx1 + 126, ry1 + 4), '畸形 草木', font=font_title, fill=(255, 255, 119))
draw_r.text((rx1 + 132, ry1 + 27), '鲜活根须', font=font_title, fill=(255, 255, 119))
rare_body_lines = [
    '由神圣动物守卫',
    '神圣动物生成率提高 103%',
    '遭遇战完成时，区域内受荒林鬼灵',
    '影响的怪物数量提高 102%',
    '神圣动物受到 4411 个额外荒林鬼灵影响',
    '神圣动物掉落的命能数量提高 105%',
]
for idx, line in enumerate(rare_body_lines):
    draw_r.text((rx1 + 14, rby1 + 8 + idx * 24), line, font=font_body, fill=(136, 136, 255))
rare_img = cv2.cvtColor(np.array(pil_r), cv2.COLOR_RGB2BGR)
rcx = (rx1 + rx2) // 2
for idx, key in enumerate(('chaos', 'scouring')):
    ox = rcx - 48 + idx * 56
    oy = rby2 + 12
    cv2.rectangle(rare_img, (ox - 6, oy - 6), (ox + 44, oy + 44), (14, 14, 16), -1)
    paste_rgba(rare_img, icon_map[key], ox, oy, 38)

w_rare = v.detect_watchable_mechanic_cards(rare_img, max_cards=2)
assert len(w_rare) == 1 and w_rare[0]['rarity'] == 'rare', w_rare
assert set(w_rare[0]['currencyKeys']) >= {'chaos', 'scouring'}, w_rare
assert abs(w_rare[0]['cardRegion']['height'] - (rhh + rbh)) <= 24, f'双行金色标题 5 行词条不得被截断: {w_rare[0]}'

# 1c. 洗词过程中从矮未鉴定卡展开为高双行金标卡：tracking_roi 必须完整包住新卡不跟丢
roi_rect = r._compute_tracking_roi(w_unid[0]['cardRegion'], W, H)
assert roi_rect is not None
tox, toy, trw, trh = roi_rect
assert toy <= ry1 and tox <= rx1 and tox + trw >= rx2, f'tracking_roi 应容纳卡片向上展开: {roi_rect}'
sub_rare = rare_img[toy:toy+trh, tox:tox+trw]
anchor_unid = (w_unid[0]['center']['x'], w_unid[0]['center']['y'])
loc_after = v.locate_mechanic_card(sub_rare, anchor=anchor_unid, roi_offset=(tox, toy), full_frame_size=(W, H))
assert loc_after is not None and loc_after['rarity'] == 'rare', loc_after

# 2. 全套负样本回归（误检必须严格为 0！）
# 2a. 空旷红褐沙地 + 蓝色小地图线 + 多色技能特效
neg_empty = sand_bg.copy()
cv2.polylines(neg_empty, [np.array([[420, 260], [680, 180], [920, 460], [640, 720]], dtype=np.int32)], False, (235, 165, 120), 3)
for cx, cy, col in [(700, 400, (80, 215, 250)), (860, 350, (240, 140, 130)), (620, 480, (60, 60, 225)), (980, 440, (210, 110, 215))]:
    cv2.circle(neg_empty, (cx, cy), 34, col, -1)
assert v.detect_watchable_mechanic_cards(neg_empty, max_cards=4) == []

# 2b. 左移的无标题地图词缀面板 + 任务追踪面板（开背包场景）
neg_panels = sand_bg.copy()
neg_panels[240:480, 760:1050] = (14, 14, 16)
pil_p = Image.fromarray(cv2.cvtColor(neg_panels, cv2.COLOR_BGR2RGB))
draw_p = ImageDraw.Draw(pil_p)
for idx, txt in enumerate(['怪物造成的 141% 额外物理伤害视为闪电伤害', '传奇首领的伤害提高 32%', '区域内物品掉落数量提高 25%', '怪物群规模扩大 39%']):
    draw_p.text((776, 256 + idx * 30), txt, font=font_body, fill=(136, 136, 255))
draw_p.text((776, 510), '起源者之丝缕', font=font_body, fill=(235, 195, 120))
draw_p.text((776, 536), '探索位于不同舆图半区的记忆宝库 (3/4)', font=font_body, fill=(235, 235, 235))
neg_panels = cv2.cvtColor(np.array(pil_p), cv2.COLOR_RGB2BGR)
assert v.locate_mechanic_cards(neg_panels, max_cards=4) == []
assert v.detect_watchable_mechanic_cards(neg_panels, max_cards=4) == []

# 2c. 城镇/藏身处通货仓库页 + 装备悬停 Tooltip 下方偏置通货格
neg_town = np.full((H, W, 3), (34, 40, 48), dtype=np.uint8)
cv2.rectangle(neg_town, (40, 140), (540, 780), (14, 14, 16), -1)
for idx, k in enumerate(('wisdom', 'transmutation', 'alchemy', 'scouring', 'chaos', 'vaal')):
    gx = 80 + (idx % 3) * 130
    gy = 200 + (idx // 3) * 120
    cv2.rectangle(neg_town, (gx - 6, gy - 6), (gx + 44, gy + 44), (10, 10, 12), -1)
    paste_rgba(neg_town, icon_map[k], gx, gy, 38)
# 装备 Tooltip + 偏置角落的通货格
neg_town[250:282, 740:1080] = (18, 42, 68)
cv2.rectangle(neg_town, (740, 250), (1080, 253), (58, 168, 224), -1)
cv2.rectangle(neg_town, (740, 279), (1080, 282), (58, 168, 224), -1)
cv2.rectangle(neg_town, (746, 255), (772, 277), (50, 155, 215), -1)
cv2.rectangle(neg_town, (1048, 255), (1074, 277), (50, 155, 215), -1)
neg_town[282:430, 740:1080] = (8, 8, 10)
cv2.putText(neg_town, '+82 to maximum Life', (780, 340), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 140, 140), 1, cv2.LINE_AA)
cv2.rectangle(neg_town, (1030, 442), (1078, 488), (12, 12, 14), -1)
paste_rgba(neg_town, icon_map['chaos'], 1036, 446, 38)
assert v.detect_watchable_mechanic_cards(neg_town, max_cards=4) == []

# 3. Watcher 连续多帧确认（断帧清零）+ 鼠标冻结上限防幽灵按钮永久卡死
bounds = {'left': 0, 'top': 0, 'right': W, 'bottom': H}
events = []
cursor = {'pos': (40, 40)}
det_state = {'cards': [w_rare[0]]}
watcher = r.MechanicCardWatcher(
    emit_fn=lambda ev, **kw: events.append((ev, kw)),
    foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
    poe2_checker=lambda: (False, ''),
    frame_capturer=lambda rect, grabber=None: np.zeros((rect['height'], rect['width'], 3), dtype=np.uint8),
    card_detector=lambda frame, **kw: list(det_state['cards']),
    cursor_getter=lambda: cursor['pos'],
    show_confirm_frames=3,
    miss_hide_threshold=5,
    max_cursor_freeze_misses=6,
)
# 2 帧检出后断 1 帧 -> 必须清零计数，绝不误弹
watcher.step()
watcher.step()
assert len(events) == 0
det_state['cards'] = []
watcher.step()
assert len(events) == 0 and len(watcher._pending_tracks) == 0
# 重新连续 3 帧稳定一致 -> 晋升显示
det_state['cards'] = [w_rare[0]]
watcher.step()
watcher.step()
assert len(events) == 0
watcher.step()
assert len(events) == 1 and len(watcher.tracks) == 1
# 鼠标停在按钮热区：6 帧内冻结保活，超过冻结上限 + 5 帧漏检门槛后安全释放不永久滞留
cursor['pos'] = (w_rare[0]['center']['x'], w_rare[0]['currencyBottomY'] + 30)
det_state['cards'] = []
for _ in range(6):
    watcher.step()
assert len(watcher.tracks) == 1, '冻结上限内应保持显示'
for _ in range(5):
    watcher.step()
assert len(watcher.tracks) == 0 and events[-1][1]['cards'] == [], '超过冻结上限后应安全隐藏防幽灵按钮'

print(json.dumps({'ok': True}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 45000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('最大化窗口 3864x2100 黑框+小地图蓝线+右侧HUD+绿紫特效下点击按钮首轮ROI衔接、预筛回退、负样本零误检及诊断落盘', async () => {
  const pyCheck = `
import json, sys, threading
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/scripts'))})
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
import map_mechanic_vision as v
import map_mechanic_roller as r

templates = v.load_currency_templates()
icon_map = {k: art for k, _name, art in templates}

def paste_rgba(canvas, rgba, x, y, size):
    w = max(8, int(round(size * rgba.shape[1] / rgba.shape[0])))
    scaled = cv2.resize(rgba, (w, size), interpolation=cv2.INTER_AREA)
    alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
    roi = canvas[y:y+size, x:x+w].astype(np.float32)
    canvas[y:y+size, x:x+w] = np.clip(scaled[:, :, :3].astype(np.float32) * alpha + roi * (1.0 - alpha), 0, 255).astype(np.uint8)

# 1. 构造实机最大化窗口 3864x2100 (left=-12, top=-12, right=3852, bottom=2088)：
#    四周 12px 窗口外纯黑框 + 右侧 12px 副屏深色边 + 顶部白色 Windows 标题栏 +
#    右上角地图词缀面板 + 卡片左侧大片 Tab 小地图蓝线 + 左下方大片绿/紫/橙技能特效
W, H = 3864, 2100
bounds = {'left': -12, 'top': -12, 'right': 3852, 'bottom': 2088}
canvas = np.zeros((H, W, 3), dtype=np.uint8)
canvas[:, 3852:] = (30, 30, 30)
# 主画面红褐沙地 + 顶部白色窗口标题栏
canvas[12:2088, 12:3852] = (52, 82, 138)
canvas[12:48, 12:3852] = (242, 242, 242)
# 画面右下与右上大块暗影（此前会与 12px 黑框连通成全屏 100% 轮廓）
canvas[48:2088, 3260:3852] = (14, 14, 18)
canvas[1080:1680, 2550:3260] = (22, 24, 28)

font_title = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 34)
font_body = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 28)

# 左侧 Tab 小地图蓝线（直接紧贴卡片左边）与大片绿/紫/橙技能特效
cv2.polylines(canvas, [np.array([[1100, 620], [1820, 480], [2390, 820], [2020, 1260], [1480, 1180]], dtype=np.int32)], False, (235, 162, 138), 5)
cv2.circle(canvas, (1860, 1240), 210, (92, 210, 115), -1)
cv2.circle(canvas, (2140, 1160), 140, (210, 96, 198), -1)
cv2.circle(canvas, (2060, 960), 110, (68, 142, 232), -1)

# 右上角地图词缀面板蓝字
pil_bg = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
draw_bg = ImageDraw.Draw(pil_bg)
for i in range(8):
    draw_bg.text((3290, 420 + i * 48), '怪物造成的 141% 额外物理伤害', font=font_body, fill=(136, 136, 255))
neg_frame = cv2.cvtColor(np.array(pil_bg), cv2.COLOR_RGB2BGR)

# 验证无卡负样本（含 12px 黑框 + 右上地图词缀 + 小地图蓝线 + 绿紫橙特效）严格 0 误检
assert v.detect_watchable_mechanic_cards(neg_frame, max_cards=4) == [], '最大化窗口无卡负样本必须 0 误检'

# 在靠近右侧地图词缀面板处绘制双行金标 4 行词条卡片 + 2 个通货格（模拟 pos4）
pos_frame = neg_frame.copy()
rx1, ry1, rcw, rhh, rbh = 2460, 710, 636, 108, 268
rx2, rby1, rby2 = rx1 + rcw, ry1 + rhh, ry1 + rhh + rbh
pos_frame[ry1:rby1, rx1:rx2] = (18, 42, 68)
cv2.rectangle(pos_frame, (rx1, ry1), (rx2, ry1 + 6), (58, 168, 224), -1)
cv2.rectangle(pos_frame, (rx1, rby1 - 6), (rx2, rby1), (58, 168, 224), -1)
cv2.rectangle(pos_frame, (rx1 + 10, ry1 + 10), (rx1 + 68, rby1 - 10), (52, 155, 215), -1)
cv2.rectangle(pos_frame, (rx2 - 68, ry1 + 10), (rx2 - 10, rby1 - 10), (52, 155, 215), -1)
pos_frame[rby1:rby2, rx1:rx2] = (14, 14, 16)
pil_p = Image.fromarray(cv2.cvtColor(pos_frame, cv2.COLOR_BGR2RGB))
draw_p = ImageDraw.Draw(pil_p)
draw_p.text((rx1 + 240, ry1 + 8), '歪曲 繁生', font=font_title, fill=(255, 255, 119))
draw_p.text((rx1 + 246, ry1 + 54), '鲜活根须', font=font_title, fill=(255, 255, 119))
for idx, line in enumerate([
    '由神圣动物守卫',
    '可生成活性、荒野和原始神圣动物',
    '遭遇战完成时释放的荒林鬼灵提高 70%',
    '神圣动物为魔法的几率提高 96%',
    '神圣动物为稀有的几率提高 79%',
]):
    draw_p.text((rx1 + 36, rby1 + 14 + idx * 48), line, font=font_body, fill=(136, 136, 255))
pos_frame = cv2.cvtColor(np.array(pil_p), cv2.COLOR_RGB2BGR)
rcx = (rx1 + rx2) // 2
for idx, key in enumerate(('chaos', 'scouring')):
    ox = rcx - 88 + idx * 100
    oy = rby2 + 22
    cv2.rectangle(pos_frame, (ox - 10, oy - 10), (ox + 82, oy + 82), (14, 14, 16), -1)
    paste_rgba(pos_frame, icon_map[key], ox, oy, 72)

# 2. Watcher 在 3864x2100 下必须稳定检出该卡片
watch = v.detect_watchable_mechanic_cards(pos_frame, max_cards=2)
assert len(watch) == 1 and watch[0]['rarity'] == 'rare', f'Watcher 漏检: {watch}'
assert set(watch[0]['currencyKeys']) >= {'chaos', 'scouring'}, watch[0]
payload = r._watch_card_to_screen_payload(watch[0], bounds, track_id=7)

# 校验屏幕负坐标 -> 窗口相对坐标转换正确
win_cr = r._screen_rect_to_window_card_region(payload['cardScreenRegion'], bounds)
assert win_cr is not None and abs(win_cr['x'] - watch[0]['cardRegion']['x']) <= 1 and abs(win_cr['y'] - watch[0]['cardRegion']['y']) <= 1, win_cr

# 3. 模拟点击悬浮按钮启动 MapMechanicRollerSession.run_roll：
#    验证首轮直接走 initial_card_region 局部 ROI 截取（宽高远小于 3864x2100），且正常执行洗词点击不报 card_lost
capture_rects = []
def _capturer(rect, grabber=None):
    capture_rects.append(dict(rect))
    lx = max(0, int(rect['left']) - bounds['left'])
    ly = max(0, int(rect['top']) - bounds['top'])
    rw, rh = int(rect['width']), int(rect['height'])
    return np.ascontiguousarray(pos_frame[ly:min(H, ly + rh), lx:min(W, lx + rw)])

class _StubOcr:
    def __call__(self, img, **kw):
        return ([[[[0, 0], [100, 0], [100, 20], [0, 20]], '神圣动物为稀有的几率提高 79%', 0.99]], 0.0)

stop_ev = threading.Event()
events = []
session = r.MapMechanicRollerSession(
    {
        'preset': {
            'strategy': 'chaos',
            'autoIdentify': True,
            'targetGroups': [{'id': 'g1', 'name': 't', 'minMatchCount': 1, 'rules': [{'keyword': '不会命中的测试词缀', 'minValue': None}]}],
            'blacklist': [],
        },
        'maxOperations': 3,
        'stopOnMouseMove': False,
        'afterClickDelayMs': 80,
        'maxNotFoundRounds': 3,
        'playSoundOnStop': False,
        'triggerSource': 'card-overlay',
        'anchor': payload['anchor'],
        'cardRegion': payload['cardScreenRegion'],
    },
    stop_event=stop_ev,
    engine=_StubOcr(),
    emit_fn=lambda ev, **kw: events.append((ev, kw)),
    foreground_reader=lambda: (True, 'Path of Exile', 'game-foreground', 'pathofexilesteam.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: (payload['anchor']['x'], payload['currencyBottomScreenY'] + 49),
    cursor_setter=lambda x, y: True,
    click_sender=lambda hold, settle: stop_ev.set(),
    frame_capturer=_capturer,
)
res = session.run_roll()
assert res['stopCode'] == 'user_stopped' and res['operations'] == 1, res
assert capture_rects and capture_rects[0]['width'] < W and capture_rects[0]['height'] < H, f'首轮未复用 initial_card_region 局部 ROI: {capture_rects[:2]}'

# 4. 验证首帧偶发空白遮挡 miss 后，第 2 轮仍保留局部 ROI 并在恢复画面后精准续接不报 card_lost
capture_calls = {'n': 0}
def _flaky_capturer(rect, grabber=None):
    capture_calls['n'] += 1
    lx = max(0, int(rect['left']) - bounds['left'])
    ly = max(0, int(rect['top']) - bounds['top'])
    rw, rh = int(rect['width']), int(rect['height'])
    # 第 1 轮（局部 ROI + 回退全屏）均返回空黑帧模拟瞬时特效遮挡，第 2 轮恢复真实卡片画面
    src = neg_frame if capture_calls['n'] <= 2 else pos_frame
    return np.ascontiguousarray(src[ly:min(H, ly + rh), lx:min(W, lx + rw)])

stop_ev2 = threading.Event()
session2 = r.MapMechanicRollerSession(
    {
        'preset': {
            'strategy': 'chaos',
            'autoIdentify': True,
            'targetGroups': [{'id': 'g1', 'name': 't', 'minMatchCount': 1, 'rules': [{'keyword': '不会命中的测试词缀', 'minValue': None}]}],
            'blacklist': [],
        },
        'maxOperations': 3,
        'stopOnMouseMove': False,
        'afterClickDelayMs': 80,
        'maxNotFoundRounds': 3,
        'playSoundOnStop': False,
        'triggerSource': 'card-overlay',
        'anchor': payload['anchor'],
        'cardRegion': payload['cardScreenRegion'],
    },
    stop_event=stop_ev2,
    engine=_StubOcr(),
    emit_fn=lambda ev, **kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'game-foreground', 'pathofexilesteam.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: (payload['anchor']['x'], payload['currencyBottomScreenY'] + 49),
    cursor_setter=lambda x, y: True,
    click_sender=lambda hold, settle: stop_ev2.set(),
    frame_capturer=_flaky_capturer,
)
session2._interruptible_sleep = lambda _sec: (True, None, None)
res2 = session2.run_roll()
assert res2['stopCode'] == 'user_stopped' and res2['operations'] == 1, res2

print(json.dumps({'ok': True}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 30000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)

  // 5. MapMechanicRollerManager 异常停机（card_lost）诊断落盘验证
  const diagDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-mech-diag-'))
  const diagPath = path.join(diagDir, 'mechanic-roller-diagnostics.jsonl')
  let childRef = null
  const manager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    diagnosticLogPath: diagPath,
    resolveScriptPath: () => 'fake.py',
    spawnOperation: () => {
      const child = Object.assign(new EventEmitter(), {
        pid: 93219,
        killed: false,
        exitCode: null,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: { destroyed: false, write: () => {} },
        kill: () => { child.killed = true; child.exitCode = 0; child.emit('close', 0) }
      })
      childRef = child
      setTimeout(() => child.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`), 5)
      return child
    }
  })
  try {
    await manager.ensureWorker()
    manager.status = 'running'
    manager.rollCommandSent = true
    manager.activeRollAnchor = { x: 2700, y: 900 }
    manager.activeRollCardRegion = { left: 2448, top: 698, width: 636, height: 376 }
    childRef.stdout.write(`EVENT ${JSON.stringify({
      event: 'stopped',
      stopCode: 'card_lost',
      reason: '目标卡片连续多轮未检测到，已自动停止',
      operations: 0,
      diagnostic: { triggerSource: 'card-overlay', usedInitialRoi: true, notFoundStreak: 3 }
    })}\n`)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(fs.existsSync(diagPath), true, 'card_lost 应写入诊断日志')
    const lines = fs.readFileSync(diagPath, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.equal(lines.length, 1)
    assert.equal(lines[0].stopCode, 'card_lost')
    assert.equal(lines[0].anchor?.x, 2700)
    assert.equal(lines[0].diagnostic?.usedInitialRoi, true)
  } finally {
    await manager.cleanup()
    fs.rmSync(diagDir, { recursive: true, force: true })
  }
})
