import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { execFileSync } from 'node:child_process'
import { createPinia, setActivePinia } from 'pinia'

import {
  MAP_MECHANIC_ROLLER_PRESETS_STORAGE_KEY,
  MAP_MECHANIC_ROLLER_STORAGE_KEY,
  UNIVERSAL_MECHANIC_PRESET_ID,
  createDefaultMechanicRollerConfig,
  createDefaultMechanicRollerPresets,
  decideMechanicNextAction,
  detectMechanicCardLanguage,
  detectMechanicTextLanguage,
  evaluateMechanicAffixes,
  extractNumericValues,
  localizeMechanicPresetsForLanguage,
  localizeMechanicRuleKeyword,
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
  MECHANIC_ROLLER_PYTHON_MODULES,
  MapMechanicRollerManager,
  formatMechanicWorkerStderrError
} from '../electron/modules/combat/mechanicRollerManager.js'
import { createPythonLogBuffer } from '../electron/modules/system/diagnosticCollectors.js'
import * as pythonDetector from '../electron/modules/python/detector.js'
import {
  MECHANIC_FEEDBACK_CHANNEL,
  MechanicFeedbackOverlayManager,
  buildMechanicFeedbackBanner,
  computeCompactHighlightsLayout,
  computeMechanicOverlayLayout,
  convertMatchedScreenRegionsToDip,
  mechanicFeedbackBounds
} from '../electron/modules/combat/mechanicFeedbackOverlay.js'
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
import { DEFAULT_GLOBAL_SHORTCUTS, mergeGlobalShortcutSettings, normalizeGlobalShortcutSettings } from '../src/utils/shortcutConfig.js'
import { useMapMechanicRollerStore } from '../src/stores/mapMechanicRoller.js'
import { collectActiveTasks } from '../src/stores/globalActivity.js'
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

test('默认配置内置唯一 4 组合通用方案且校验规则边界与旧版迁移正确', () => {
  const cfg = createDefaultMechanicRollerConfig('cn')
  assert.equal(cfg.presets.length, 1)
  assert.equal(cfg.presets[0].id, UNIVERSAL_MECHANIC_PRESET_ID)
  assert.equal(cfg.presets[0].strategy, 'chaos')
  assert.deepEqual(cfg.presets[0].blacklist, [])
  assert.equal('maxOperations' in cfg, false)
  assert.equal(cfg.stopOnMouseMove, true)
  assert.equal(cfg.presets[0].targetGroups.length, 4)
  assert.equal(validateMechanicPreset(cfg.presets[0]).isValid, true)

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
  assert.equal('maxOperations' in migrated, false)
  assert.equal(migrated.presets.length, 2)
  assert.equal(migrated.presets[0].targetGroups.length, 1)
  assert.equal(migrated.presets[0].targetGroups[0].matchMode, 'at_least')
  assert.equal(migrated.presets[0].targetGroups[0].minMatches, 2)
  assert.equal(migrated.presets[0].targetGroups[0].rules.length, 2)
  assert.equal(migrated.presets[1].targetGroups[0].rules[0].keyword, '额外')

  const fallbackDefaults = normalizeMechanicRollerConfig({ presets: [] })
  assert.equal(fallbackDefaults.presets.length, 1)
  assert.equal(fallbackDefaults.presets[0].id, UNIVERSAL_MECHANIC_PRESET_ID)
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

test('MapMechanicRollerManager 接入全局互斥锁、常驻 worker 复用与急停释放锁', async () => {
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
          if (msg.cmd === 'roll') {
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

  const enabledCfg = { ...createDefaultMechanicRollerConfig(), enabled: true }
  manager.syncRuntimeConfig({ enabled: true, config: enabledCfg })

  // 1. 互斥锁被其他模块占用时拒绝启动
  lock.acquire('bag-stash')
  const blocked = await manager.start({ config: enabledCfg })
  assert.equal(blocked.success, false)
  assert.equal(blocked.busy, true)
  lock.release('bag-stash')

  // 2. 预热常驻 worker（无独立单次识别 probe 入口）
  assert.equal(typeof manager.probe, 'undefined')
  const warmed = await manager.prewarm({ prewarmWorker: true })
  assert.equal(warmed.success, true)
  assert.equal(spawnCount, 1)

  // 3. 启动洗词直接复用已预热 worker（spawnCount 仍为 1），并持有互斥锁
  const started = await manager.start({ config: enabledCfg })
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
  assert.equal(shortcutFeatureId('mechanicRollProbe'), null)
  assert.equal(DEFAULT_GLOBAL_SHORTCUTS.mechanicRollStart, '')
  assert.equal(DEFAULT_GLOBAL_SHORTCUTS.mechanicRollProbe, undefined)
  // 老用户本地配置残留 mechanicRollProbe 时静默剥离，不报错且保留启停热键
  const migratedShortcuts = mergeGlobalShortcutSettings({ end: 'Alt+3', mechanicRollStart: 'F1', mechanicRollProbe: 'F2' })
  assert.equal(migratedShortcuts.mechanicRollStart, 'F1')
  assert.equal(Object.hasOwn(migratedShortcuts, 'mechanicRollProbe'), false)
  assert.equal(Object.hasOwn(normalizeGlobalShortcutSettings({ mechanicRollProbe: 'F2' }), 'mechanicRollProbe'), false)

  // 双服 IPC 与热键策略
  const cnCtx = serverContext('cn')
  const intlCtx = serverContext('international')
  assert.equal(serverShortcutAllowed(cnCtx, 'mechanicRollStart'), true)
  assert.equal(serverShortcutAllowed(intlCtx, 'mechanicRollStart'), true)
  assert.equal(serverChannelFailure(cnCtx, 'combat-mechanic-roll-start'), null)
  assert.equal(serverChannelFailure(intlCtx, 'combat-mechanic-roll-start'), null)
  assert.equal(serverChannelFailure(intlCtx, 'combat-mechanic-roll-status'), null)
  // 已移除单次识别热键、设置项与 IPC 桥接
  assert.doesNotMatch(readRepo('src/domains/settings/panels/GeneralSettingsPanel.vue'), /mechanicRollProbe|玩法单次识别/)
  assert.doesNotMatch(readRepo('electron/preload.cjs'), /probeMechanicRoller|combat-mechanic-roll-probe/)
  assert.doesNotMatch(readRepo('electron/modules/ipc/combat.js'), /combat-mechanic-roll-probe/)
  assert.match(readRepo('electron/modules/ipc/shortcut.js'), /mechanicRollProbe/)

  // 第二批权限解耦：已移除旧高权限玩法 OCR Worker 入口，改为 host.py 版本化单步协议（其余高权入口不受影响）
  assert.equal(ELEVATED_OPERATION_IDS.includes('combat.mechanic-roll'), false)
  const hostPy = readRepo('src/assets/elevated-automation-host/host.py')
  assert.doesNotMatch(hostPy, /"combat\.mechanic-roll":\s*OperationSpec/)
  assert.match(hostPy, /"mechanic-step-execute"/)
  assert.match(hostPy, /"mechanic-step-cancel"/)

  // 页面三 Tab 对齐项目统一页签布局且保持向后兼容
  const combatView = readRepo('src/domains/combat/CombatView.vue')
  const pageShell = readRepo('src/components/Layout/PrimaryPageShell.vue')
  assert.match(combatView, /<PrimaryPageShell\b/)
  assert.match(combatView, /:tabs="combatTabs"/)
  assert.match(pageShell, /primary-page--column/)
  assert.match(pageShell, /primary-page__tabs/)
  assert.match(pageShell, /primary-page__scroll/)
  assert.match(pageShell, /primary-page__content/)
  assert.match(pageShell, /<el-tabs/)
  assert.match(combatView, /name:\s*'potion'/)
  assert.match(combatView, /name:\s*'portal'/)
  assert.match(combatView, /name:\s*'mechanic'/)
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
  assert.equal(store.config.presets.length, 1)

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
  assert.ok(storageMap.has(MAP_MECHANIC_ROLLER_PRESETS_STORAGE_KEY))
  const savedRuntime = JSON.parse(storageMap.get(MAP_MECHANIC_ROLLER_STORAGE_KEY))
  const savedPresets = JSON.parse(storageMap.get(MAP_MECHANIC_ROLLER_PRESETS_STORAGE_KEY))
  assert.equal(savedRuntime.presets, undefined, '单服运行态键不应重复写入 presets')
  assert.ok(savedPresets.presets.some(item => item.id === created.id))
  assert.equal(store.deletePreset(created.id), true)
})

test('Pinia Store 识别回显最多保留最近 10 次、倒序排列且按 observationSeq 与 requestId 去重', t => {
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
  assert.deepEqual(store.recognitionHistory, [])

  // 1. 同一 observationSeq 多次推送与非识别事件（clicked / ready）携带旧 observationSeq 均仅入队 1 次
  const firstObs = { found: true, rarity: 'rare', affixLines: ['第 1 次洗词词缀'] }
  const firstDec = { action: 'click', currency: 'chaos', reason: '未达标，点混沌石' }
  store.applyStatus({ event: 'progress', observationSeq: 1, lastObservation: firstObs, lastDecision: firstDec })
  store.applyStatus({ event: 'progress', observationSeq: 1, lastObservation: firstObs, lastDecision: firstDec })
  store.applyStatus({ event: 'clicked', observationSeq: 1, lastObservation: firstObs, lastDecision: firstDec })
  assert.equal(store.recognitionHistory.length, 1)
  assert.equal(store.recognitionHistory[0].source, 'roll')
  assert.equal(store.recognitionHistory[0].observation.affixLines[0], '第 1 次洗词词缀')

  // 2. 连续推送 11 次自动洗词识别（总计 12 次），仅保留最新 10 次且最新排在索引 0
  for (let i = 2; i <= 12; i += 1) {
    store.applyStatus({
      event: 'progress',
      observationSeq: i,
      lastObservation: { found: true, rarity: 'rare', affixLines: [`第 ${i} 次词缀`] },
      lastDecision: { action: i === 12 ? 'stop' : 'click', stopCode: i === 12 ? 'matched' : '', reason: `第 ${i} 次判定` }
    })
  }
  assert.equal(store.recognitionHistory.length, 10)
  assert.equal(store.recognitionHistory[0].observation.affixLines[0], '第 12 次词缀')
  assert.equal(store.recognitionHistory[0].decision.stopCode, 'matched')
  assert.equal(store.recognitionHistory[9].observation.affixLines[0], '第 3 次词缀')
  assert.equal(store.lastObservation.affixLines[0], '第 12 次词缀')
  assert.equal(store.lastDecision.reason, '第 12 次判定')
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

  // 校对默认国服/国际服唯一通用预设能精准命中庄园与保险箱官方实机词缀文本
  const cnDefaults = createDefaultMechanicRollerConfig('cn')
  const cnUniversal = cnDefaults.presets[0]
  assert.equal(cnUniversal.id, UNIVERSAL_MECHANIC_PRESET_ID)
  assert.equal(evaluateMechanicAffixes(['内含物品的数量提高 55%'], cnUniversal).satisfied, true)
  assert.equal(evaluateMechanicAffixes(['内含 4 个额外物品', '内含物品的数量提高 42%'], cnUniversal).satisfied, true)
  assert.equal(evaluateMechanicAffixes(['3 阶神圣动物额外掉落 1 叠未知命运卡'], cnUniversal).satisfied, true)
  assert.equal(
    evaluateMechanicAffixes(['神圣动物掉落的命能数量提高 78%', '额外生成 3 只稀有 3 阶神圣动物'], cnUniversal).satisfied,
    true
  )
  // 单条命能高产词缀不满足至少 2 条
  assert.equal(
    evaluateMechanicAffixes(['神圣动物掉落的命能数量提高 78%'], cnUniversal).satisfied,
    false
  )

  const intlDefaults = createDefaultMechanicRollerConfig('international')
  const intlUniversal = intlDefaults.presets[0]
  assert.equal(
    evaluateMechanicAffixes(['Items dropped by Sacred Fauna are Duplicated'], intlUniversal).satisfied,
    true
  )
  assert.equal(
    evaluateMechanicAffixes(['Contains 6 additional Items'], intlUniversal).satisfied,
    true
  )
})

test('自动填充搜索排序：多词拆词、中英互搜、aliases 命中、黑名单危险词置顶与方案上下文排序', () => {
  const harvestPreset = {
    id: 'ctx-harvest',
    name: '庄园根须测试方案',
    targetGroups: [{ id: 'g1', name: '庄园', enabled: true, matchMode: 'any', rules: [{ id: 'r1', enabled: true, keyword: '神圣动物掉落的命能数量提高 #%', operator: '>=', value: 75 }] }],
    blacklist: []
  }
  const strongboxPreset = {
    id: 'ctx-strongbox',
    name: '保险箱测试方案',
    targetGroups: [{ id: 'g1', name: '保险箱', enabled: true, matchMode: 'any', rules: [{ id: 'r1', enabled: true, keyword: '内含 # 个额外物品', operator: '>=', value: 5 }] }],
    blacklist: []
  }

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

  // 8. 默认唯一通用预设跟随生效语言（写入完整带 # 词条）
  const intlCnPresets = createDefaultMechanicRollerPresets({
    serverId: 'international',
    localizationStatus: { mode: 'simplified', mappingState: 'active', resourceVersion: 'r1' }
  })
  assert.equal(intlCnPresets.length, 1)
  assert.equal(intlCnPresets[0].name, '庄园根须 + 保险箱（通用）')
  assert.equal(intlCnPresets[0].targetGroups[1].rules[0].keyword, '神圣动物掉落的命能数量提高 #%')
  assert.equal(intlCnPresets[0].targetGroups[2].rules[0].keyword, '内含 # 个额外物品')

  const intlTwPresets = createDefaultMechanicRollerPresets({
    serverId: 'international',
    localizationStatus: { mode: 'traditional', mappingState: 'none' }
  })
  assert.equal(intlTwPresets.length, 1)
  assert.equal(intlTwPresets[0].name, '莊園根鬚 + 保險箱（通用）')
  assert.equal(intlTwPresets[0].targetGroups[1].rules[0].keyword, '神聖動物掉落的命能數量提高 #%')
  assert.equal(intlTwPresets[0].targetGroups[2].rules[0].keyword, '內含 # 個額外物品')

  // 9. 响应式全局语言状态切换（无需重启；未保存默认预设与已持久化预设均实时跟随，自定义非词库词条原样保留）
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
  assert.equal(store.config.presets[0].name, 'Sacred Flora + Strongbox (Universal)')
  assert.equal(store.config.presets[0].targetGroups[1].rules[0].keyword, 'Sacred Fauna drop #% increased Quantity of Lifeforce')

  // 动态切到国际服简体汉化，未修改的默认预设与生效语言实时响应
  applyLocalizationStatusSnapshot({ mode: 'simplified', mappingState: 'active', resourceVersion: 'r2' })
  assert.equal(effectiveGameLanguage.value, 'zh-CN')
  return Promise.resolve().then(async () => {
    assert.equal(store.config.presets[0].name, '庄园根须 + 保险箱（通用）')
    assert.equal(store.config.presets[0].targetGroups[1].rules[0].keyword, '神圣动物掉落的命能数量提高 #%')

    // 持久化并添加自定义词条后，再次切换语言：词库词条自动跟随语言，手输自定义词与自定义方案名 100% 保留
    const custom = store.createPreset('我的专属方案')
    custom.targetGroups[0].rules[0].keyword = '神圣动物掉落的命能数量提高 #%'
    custom.targetGroups[0].rules.push({ id: 'r-custom', enabled: true, keyword: '完全自定义的私密关键词', operator: 'none', value: 0 })
    custom.blacklist.push({ id: 'b-known', enabled: true, keyword: '引爆附近的灵柩' })
    store.persist()

    applyLocalizationStatusSnapshot({ mode: null, mappingState: 'none', resourceVersion: '', scan: { applied: false } })
    assert.equal(effectiveGameLanguage.value, 'en')
    await Promise.resolve()
    const localizedUniversal = store.config.presets.find(p => p.id === UNIVERSAL_MECHANIC_PRESET_ID)
    const localizedCustom = store.config.presets.find(p => p.id === custom.id)
    assert.equal(localizedUniversal.name, 'Sacred Flora + Strongbox (Universal)')
    assert.equal(localizedUniversal.targetGroups[1].rules[0].keyword, 'Sacred Fauna drop #% increased Quantity of Lifeforce')
    assert.equal(localizedCustom.name, '我的专属方案')
    assert.equal(localizedCustom.targetGroups[0].rules[0].keyword, 'Sacred Fauna drop #% increased Quantity of Lifeforce')
    assert.equal(localizedCustom.targetGroups[0].rules[1].keyword, '完全自定义的私密关键词')
    assert.equal(localizedCustom.blacklist[0].keyword, 'Detonates nearby corpses')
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
  const cnPreset = {
    ...createDefaultMechanicRollerPresets('zh-CN')[0],
    blacklist: [{ id: 'ban-dd-cn', enabled: true, keyword: '引爆附近的灵柩' }]
  }
  const banEnCard = evaluateMechanicAffixes(
    ['Contains 6 additional Items', 'Detonates nearby Corpses'],
    cnPreset
  )
  assert.equal(banEnCard.satisfied, false)
  assert.equal(banEnCard.reason, 'blacklist_hit')
  assert.equal(banEnCard.matchedBlacklist[0].keyword, '引爆附近的灵柩')

  const enPreset = {
    ...createDefaultMechanicRollerPresets('en')[0],
    blacklist: [{ id: 'ban-dd-en', enabled: true, keyword: 'Detonates nearby corpses' }]
  }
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
    cur_v = {"pos": (400, 360)}
    sess_vaal = mmr.MapMechanicRollerSession(
        {"preset": preset("chaos", applyVaalOnMatch=True), "playSoundOnStop": False, "operation_delay_ms": 1, "afterClickDelayMs": 80, "fixed_timing": {"button_hold_ms": 1, "release_settle_ms": 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: events_vaal.append((ev, kw)),
        foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: cur_v["pos"],
        cursor_setter=lambda x, y: (cur_v.__setitem__("pos", (x, y)), True)[1],
        click_sender=lambda h, r: clicks_vaal.append(1) or True,
        frame_capturer=lambda rect, grabber=None: dummy_frame,
    )
    sess_vaal._verify_target_still_present_before_click = lambda **kw: True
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
    cur_rv = {"pos": (400, 360)}
    sess_rv = mmr.MapMechanicRollerSession(
        {"preset": preset("alteration", applyRegalOnMatch=True, applyVaalOnMatch=True), "playSoundOnStop": False, "operation_delay_ms": 1, "afterClickDelayMs": 80, "fixed_timing": {"button_hold_ms": 1, "release_settle_ms": 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: clicked_currencies.append(kw.get("currency")) if ev == "clicked" else None,
        foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: cur_rv["pos"],
        cursor_setter=lambda x, y: (cur_rv.__setitem__("pos", (x, y)), True)[1],
        click_sender=lambda h, r: clicks_rv.append(1) or True,
        frame_capturer=lambda rect, grabber=None: dummy_frame,
    )
    sess_rv._verify_target_still_present_before_click = lambda **kw: True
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
    sess_a._verify_target_still_present_before_click = lambda **kw: True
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
    cur_b = {"pos": (400, 400)}
    sess_b = mmr.MapMechanicRollerSession(
        {"preset": preset, "playSoundOnStop": False, "operation_delay_ms": 1, "afterClickDelayMs": 80, "maxMissingCurrencyRounds": 3, "missingCurrencyRetryDelayMs": 15, "fixed_timing": {"button_hold_ms": 1, "release_settle_ms": 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: cur_b["pos"],
        cursor_setter=lambda x, y: (cur_b.__setitem__("pos", (x, y)), True)[1],
        click_sender=lambda h, r: True,
        frame_capturer=lambda rect, grabber=None: dummy_frame,
    )
    sess_b._verify_target_still_present_before_click = lambda **kw: True
    res_b = sess_b.run_roll()
    assert res_b["stopCode"] == "missing_currency" and step_b["n"] == 5 and res_b["operations"] == 0, (res_b, step_b)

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
    cur_c = {"pos": (880, 400)}
    sess_c = mmr.MapMechanicRollerSession(
        {"preset": preset, "playSoundOnStop": False, "operation_delay_ms": 1, "afterClickDelayMs": 120, "maxNotFoundRounds": 2, "fixed_timing": {"button_hold_ms": 1, "release_settle_ms": 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, "Path of Exile", "ok", "PathOfExile.exe", bounds),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: cur_c["pos"],
        cursor_setter=lambda x, y: (cur_c.__setitem__("pos", (x, y)), True)[1],
        click_sender=lambda h, r: True,
        frame_capturer=lambda rect, grabber=None: dummy_frame,
    )
    sess_c._verify_target_still_present_before_click = lambda **kw: True
    sess_c._interruptible_sleep = lambda sec: (sleep_calls.append(sec), (True, None, None))[1]
    res_c = sess_c.run_roll()
    assert res_c["stopCode"] == "matched" and res_c["operations"] == 1, res_c
    assert sleep_calls and sleep_calls[0] >= 0.28, f"点击 wisdom 后等待缓冲应 >= 280ms: {sleep_calls}"
    assert None in anchors_seen[1:] or all(a is None for a in anchors_seen), f"无鼠标全图模式丢卡应回退 anchor=None: {anchors_seen}"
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

  const enabledCnCfg = { ...createDefaultMechanicRollerConfig('cn'), enabled: true }
  manager.syncRuntimeConfig({ enabled: true, config: enabledCnCfg })
  const startRes = await manager.start({ config: enabledCnCfg })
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

test('P0 #2 & P2 #7: 浅层安装路径解析不越界抛 IndexError，且常驻 worker roll 异常捕获后保持存活', () => {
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

# 2. 常驻 worker 处理异常 cmd=roll 抛出未预期异常时，返回 stopped(stopCode=runtime_error) 并保持 worker 存活处理后续指令
emitted = []
roll_calls = {"n": 0}

class FakeSession:
    def __init__(self, config, stop_event=None, engine=None):
        self.config = config
    def run_roll(self):
        roll_calls["n"] += 1
        if roll_calls["n"] == 1:
            raise RuntimeError("simulated rapidocr crash")
        mmr.emit("stopped", stopCode="matched", reason="ok", operations=1)
        return {"success": True}

stdin_lines = "\\n".join([
    json.dumps({"cmd": "roll", "requestId": "req-err", "config": {}}),
    json.dumps({"cmd": "stop", "requestId": "req-stop"}),
    json.dumps({"cmd": "shutdown"}),
]) + "\\n"

with patch.object(mmr, "get_ocr_engine", return_value=object()), \\
     patch.object(mmr, "warmup_ocr_engine", return_value={"recWarmupMs": 1.0, "detWarmupMs": 1.0, "recSelfCheckOk": True, "detSelfCheckOk": True}), \\
     patch.object(mmr, "MapMechanicRollerSession", FakeSession), \\
     patch.object(mmr, "emit", side_effect=lambda ev, **kw: emitted.append({"event": ev, **kw})), \\
     patch.object(sys, "stdin", io.StringIO(stdin_lines)):
    rc = mmr.run_worker_loop()

assert rc == 0, rc
stopped_events = [e for e in emitted if e.get("event") == "stopped"]
assert len(stopped_events) >= 1, emitted
assert stopped_events[0]["stopCode"] == "runtime_error"
assert "simulated rapidocr crash" in stopped_events[0]["reason"]
assert any(e.get("event") == "stop_ack" and e.get("requestId") == "req-stop" for e in emitted), emitted

print("PY_SHALLOW_AND_WORKER_RESILIENCE_OK")
`
  const output = execFileSync(PYTHON_EXE, ['-c', pythonCheck], { encoding: 'utf8', timeout: 30000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_SHALLOW_AND_WORKER_RESILIENCE_OK')
})

test('P1 #3: 冷启动 ensureWorker 期间触发 stop() 不下发 roll 且释放锁，stopping 宽限期拒绝 start 重入', async () => {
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

    const enabledCfgA = { ...createDefaultMechanicRollerConfig('cn'), enabled: true }
    manager.syncRuntimeConfig({ enabled: true, config: enabledCfgA })
    const startPromise = manager.start({ config: enabledCfgA })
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

  // 场景 B：stopping 宽限期内同步拦截并发 start()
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

    const enabledCfgB = { ...createDefaultMechanicRollerConfig('cn'), enabled: true }
    manager.syncRuntimeConfig({ enabled: true, config: enabledCfgB })
    const started = await manager.start({ config: enabledCfgB })
    assert.equal(started.success, true)
    await new Promise(resolve => setTimeout(resolve, 15))
    assert.equal(manager.getStatus().status, 'running')

    const stopPromise = manager.stop('user')
    assert.equal(manager.getStatus().status, 'stopping')

    const reenterStart = await manager.start({ config: enabledCfgB })
    assert.equal(reenterStart.success, false)
    assert.equal(reenterStart.busy, true)
    assert.match(reenterStart.error, /正在停止/)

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
cur_mv = {'pos': (800, 450)}
sess = mmr.MapMechanicRollerSession(
    {'preset': preset_hit, 'playSoundOnStop': False, 'operation_delay_ms': 1, 'afterClickDelayMs': 80, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
    stop_event=threading.Event(),
    engine=engine,
    emit_fn=lambda ev, **kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: cur_mv['pos'],
    cursor_setter=lambda x, y: (cur_mv.__setitem__('pos', (x, y)), True)[1],
    click_sender=on_click,
    frame_capturer=capturer_move,
)
sess._interruptible_sleep = lambda _sec: (True, None, None)
res = sess.run_roll()
# 锁卡后卡片大幅瞬移 800px 严禁静默换卡，局部 ROI 失配后回退全图校验并安全停机 card_lost
assert res['stopCode'] == 'card_lost' and res['operations'] == 1, res
assert any(r['width'] < W and r['height'] < H for r in captured_rects), f'应使用局部 ROI 截图: {captured_rects}'
assert captured_rects[-1]['width'] == W and captured_rects[-1]['height'] == H, f'ROI 丢卡应自动回退全窗口截图: {captured_rects}'
# 同位置同底边卡片更新达标词缀后正常 matched 并输出精确 matchedScreenRegions
miss_obs_0 = v.analyze_mechanic_frame(img_miss, engine=engine, include_title_ocr=False, fast_skip_body_ocr=True)
hit_probe = make_2k_card(rare_lines, ['chaos', 'scouring', 'exalted', 'vaal'], 'rare', cx=700, cy=380)
hit_obs_0 = v.analyze_mechanic_frame(hit_probe, engine=engine, include_title_ocr=False, fast_skip_body_ocr=True)
miss_bot = miss_obs_0['cardRegion']['y'] + miss_obs_0['cardRegion']['height']
hit_bot = hit_obs_0['cardRegion']['y'] + hit_obs_0['cardRegion']['height']
img_hit_same = make_2k_card(rare_lines, ['chaos', 'scouring', 'exalted', 'vaal'], 'rare', cx=700, cy=380 - (hit_bot - miss_bot))
step_same = {'n': 0}
cur_same = {'pos': (800, 450)}
def capturer_same(rect, grabber=None):
    l, t, w, h = rect['left'], rect['top'], rect['width'], rect['height']
    src = img_miss if step_same['n'] == 0 else img_hit_same
    return src[t:t+h, l:l+w]
sess_same = mmr.MapMechanicRollerSession(
    {'preset': preset_hit, 'playSoundOnStop': False, 'operation_delay_ms': 1, 'afterClickDelayMs': 80, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
    stop_event=threading.Event(),
    engine=engine,
    emit_fn=lambda ev, **kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: cur_same['pos'],
    cursor_setter=lambda x, y: (cur_same.__setitem__('pos', (x, y)), True)[1],
    click_sender=lambda _h, _r: (step_same.__setitem__('n', step_same['n'] + 1), True)[1],
    frame_capturer=capturer_same,
)
sess_same._interruptible_sleep = lambda _sec: (True, None, None)
res_same = sess_same.run_roll()
assert res_same['stopCode'] == 'matched' and res_same['operations'] == 1, res_same
assert len(res_same['matchedScreenRegions']) == 2, res_same['matchedScreenRegions']

# 6. 锁定通货图标尺度加速（窄尺度缺通货时自动回退全尺度找回）
tray_reg = full_obs['trayRegion']
tray_bgr = img_rare[tray_reg['y']:tray_reg['y']+tray_reg['height'], tray_reg['x']:tray_reg['x']+tray_reg['width']]
wrong_hint_icons = v.detect_currency_icons_in_tray(tray_bgr, frame_height=H, hint_icon_size=64)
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
    cur_m = {'pos': (700, 360)}
    sess = mmr.MapMechanicRollerSession(
        {'preset': preset, 'playSoundOnStop': False, 'operation_delay_ms': 1, 'afterClickDelayMs': 80, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev_name, **kw: emitted.append((ev_name, kw)),
        foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: cur_m['pos'],
        cursor_setter=lambda x, y: (cur_m.__setitem__('pos', (x, y)), True)[1],
        click_sender=lambda h, r: True,
        frame_capturer=lambda rect, grabber=None: dummy,
    )
    sess._verify_target_still_present_before_click = lambda **kw: True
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
    cur_mv2 = {'pos': (700, 360)}
    sess_v = mmr.MapMechanicRollerSession(
        {'preset': preset_vaal, 'playSoundOnStop': False, 'operation_delay_ms': 1, 'afterClickDelayMs': 80, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev_name, **kw: None,
        foreground_reader=lambda: (True, 'Path of Exile', 'ok', 'PathOfExile.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: cur_mv2['pos'],
        cursor_setter=lambda x, y: (cur_mv2.__setitem__('pos', (x, y)), True)[1],
        click_sender=lambda h, r: True,
        frame_capturer=lambda rect, grabber=None: dummy,
    )
    sess_v._verify_target_still_present_before_click = lambda **kw: True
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

  // 3a. 第二批权限解耦：prewarmWorker=true 时完全退出权限探测，直接以单一本地进程启动常驻视觉/OCR Worker（零 UAC、不走提权 spawnOperation）
  {
    spawnCount = 0
    let fallbackSpawnCount = 0
    let probeCount = 0
    primeCount = 0
    const mgr = new MapMechanicRollerManager({
      python: { detectPythonPath: () => 'fake-python.exe' },
      feedbackOverlay: { prime: () => { primeCount += 1 }, showForStatus: () => {}, clearHighlights: () => {} },
      elevatedAutomation: {
        hasActiveConnection: () => false,
        shouldUseElevatedHost: async () => { probeCount += 1; return true }
      },
      platform: 'win32',
      resolveScriptPath: () => 'fake_script.py',
      spawnOperation: () => { spawnCount += 1; return makeFakeChild() },
      fallbackSpawn: () => { fallbackSpawnCount += 1; return makeFakeChild() },
      stopProcess: async () => true
    })
    mgr.syncRuntimeConfig({ enabled: true, config: { ...createDefaultMechanicRollerConfig('cn'), enabled: true } })
    primeCount = 0
    const res = await mgr.prewarm({ primeOverlay: true, prewarmWorker: true })
    assert.equal(res.success, true)
    assert.equal(res.prewarmed, true)
    assert.equal(primeCount, 1, '预热时应提前 prime 状态浮窗')
    assert.equal(probeCount, 0, '第二批解耦后模型预热应完全退出权限探测')
    assert.equal(spawnCount, 0, '绝不能调用提权 spawnOperation 弹 UAC')
    assert.equal(fallbackSpawnCount, 1, '应通过本地 fallbackSpawn 启动单一常驻视觉/OCR Worker')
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

    const warmCfg = { ...createDefaultMechanicRollerConfig('cn'), enabled: true }
    mgr.syncRuntimeConfig({ enabled: true, config: warmCfg })
    const preRes = await mgr.prewarm({ primeOverlay: true, prewarmWorker: true })
    assert.equal(preRes.success, true)
    assert.equal(preRes.prewarmed, true)
    assert.equal(spawnCount, 1)
    assert.equal(mgr.getStatus().workerReady, true)

    // 热启动：worker 已就绪 -> 不向浮窗发送 starting 横幅（避免闪两下），但清理旧高亮框，随后直接发 started
    const warmStart = await mgr.start({ config: warmCfg })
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

    const coldCfg = { ...createDefaultMechanicRollerConfig('cn'), enabled: true }
    mgr.syncRuntimeConfig({ enabled: true, config: coldCfg })
    const startPromise = mgr.start({ config: coldCfg, emergencyStopShortcut: 'Alt+9' })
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

# 1. 验证默认线程数收敛为 min(6, max(2, cpu // 3))
captured_params = []
class FakeRapidOCR:
    def __init__(self, params=None):
        captured_params.append(params or {})

with patch('rapidocr.RapidOCR', FakeRapidOCR):
    for cpu_cnt, expected in [(4, 2), (8, 2), (12, 4), (16, 5), (20, 6), (32, 6)]:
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

    manager.syncRuntimeConfig({ enabled: true, config: { ...createDefaultMechanicRollerConfig('cn'), enabled: true } })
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
    manager.syncRuntimeConfig({ enabled: true, config: { ...createDefaultMechanicRollerConfig('cn'), enabled: true } })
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

    // 关闭态拦截全部触发入口（且已移除单次识别入口）
    assert.equal(await controller.startMapMechanicRoller(), false)
    assert.equal(await controller.toggleMapMechanicRoller(), false)
    assert.equal(typeof controller.probeMapMechanicCard, 'undefined')
    assert.equal(calls.some(entry => entry[0] === 'start'), false)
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

  assert.match(scriptServiceSrc, /if \(!useMapMechanicRollerStore\(\)\.config\.enabled\)[\s\S]*delete registeredShortcuts\.mechanicRollStart/)
  assert.match(scriptServiceSrc, /mechanicRollStart:\s*toggleMapMechanicRoller/)
  assert.doesNotMatch(scriptServiceSrc, /mechanicRollProbe|probeMapMechanicCard/)
  assert.match(tabSrc, /<span class="switch-field__label">启用功能<\/span>[\s\S]*?<el-switch/)
  assert.doesNotMatch(tabSrc, /启用功能（模型常驻）|enabled-toggle|单次识别|mechanicRollProbe|handleStart|handleProbe|预设方案与洗词策略/)
  assert.doesNotMatch(tabSrc, /<el-button[^>]*>[\s\S]*?开始洗词[\s\S]*?<\/el-button>/)
  assert.match(tabSrc, /data-module="mechanic-preset-bar"[\s\S]*?<strong>预设方案<\/strong>[\s\S]*?<PresetBar/)
  assert.match(tabSrc, /<strong>洗词策略<\/strong>/)
  assert.match(tabSrc, /补瓦尔宝珠腐化<\/span>[\s\S]*?QuestionFilled[\s\S]*?<el-switch[\s\S]*?activePreset\.applyVaalOnMatch/)
  assert.match(tabSrc, /洗出后自动开启<\/span>[\s\S]*?QuestionFilled[\s\S]*?<el-switch[\s\S]*?activePreset\.autoTriggerOnMatch/)
  assert.match(tabSrc, /移动鼠标自动停止<\/span>[\s\S]*?QuestionFilled[\s\S]*?<el-switch[\s\S]*?store\.config\.stopOnMouseMove/)
  assert.match(tabSrc, /停止提示音<\/span>[\s\S]*?<el-switch[\s\S]*?store\.config\.playSoundOnStop/)
  assert.match(tabSrc, /<strong>目标词条组合<\/strong>[\s\S]*?content="满足任一启用组合即达标"[\s\S]*?QuestionFilled[\s\S]*?class="group-count-text"[\s\S]*?\{\{\s*enabledGroupCount\s*\}\}\/\{\{\s*activePreset\.targetGroups\.length\s*\}\}/)
  assert.doesNotMatch(tabSrc, /<el-tag[^>]*>\s*满足任一启用组合即达标\s*<\/el-tag>/)
  assert.doesNotMatch(tabSrc, /<el-tag[^>]*>\s*已启用\s*\{\{\s*enabledGroupCount/)
  assert.doesNotMatch(tabSrc, /条有效/)
  assert.doesNotMatch(tabSrc, /已启用\s*\{\{\s*enabledBlacklistCount|enabledBlacklistCount/)
  assert.match(tabSrc, /class="group-add-row"[\s\S]*?@click="handleAddGroup"[\s\S]*?新建组合/)
  assert.doesNotMatch(tabSrc, /<strong>目标词条组合<\/strong>[\s\S]*?handleAddGroup[\s\S]*?<div class="group-list">/)
  assert.match(tabSrc, /data-module="mechanic-recognition-echo"[\s\S]*?<strong>最近识别回显<\/strong>/)
  assert.match(tabSrc, /v-if="idx === 0" class="echo-latest-panel"/)
  assert.match(tabSrc, /class="echo-history-summary"[\s\S]*?@click="toggleHistoryRecord\(record\.id\)"/)
  assert.match(tabSrc, /watch\(\s*\(\) => latestRecord\.value\?\.id,\s*\(\) => \{\s*expandedHistoryIds\.value = new Set\(\)/)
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
  const persisted = JSON.parse(storageMap.get(MAP_MECHANIC_ROLLER_PRESETS_STORAGE_KEY))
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
        sess._verify_target_still_present_before_click = lambda **kw: True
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

  const graphicsImpactTip = '去黑暗等影响游戏画面效果的修改，极大概率会影响识别效果'
  const prescriptiveRe = /建议还原|请还原|还原|停用|更换|卸载/

  for (const settingName of requiredSettings) {
    assert.ok(tabSrc.includes(settingName), `MapMechanicRollerTab.vue 缺少游戏设置提示原名：${settingName}`)
  }
  const tipContentMatch = tabSrc.match(/<div class="accuracy-tip-content">([\s\S]*?)<\/div>/)
  assert.ok(tipContentMatch, 'MapMechanicRollerTab.vue 应包含 .accuracy-tip-content')
  assert.ok(tipContentMatch[1].includes(graphicsImpactTip), 'MapMechanicRollerTab.vue 识别率优化提示应包含画面修改影响识别说明')
  assert.doesNotMatch(tipContentMatch[1], prescriptiveRe, 'MapMechanicRollerTab.vue 画面修改提示应保持中性事实陈述')

  const helpSrc = readRepo('src/domains/help/helpContent.js')
  const combatHelpMatch = helpSrc.match(/moduleTopic\(\{\s*id:\s*'combat'[\s\S]*?\}\)/)
  assert.ok(combatHelpMatch, 'helpContent.js 应包含 combat 帮助主题')
  for (const settingName of requiredSettings) {
    assert.ok(combatHelpMatch[0].includes(settingName), `helpContent.js combat 主题缺少游戏设置提示原名：${settingName}`)
  }
  assert.ok(combatHelpMatch[0].includes(graphicsImpactTip), 'helpContent.js combat 主题应包含画面修改影响识别说明')
  assert.doesNotMatch(combatHelpMatch[0], prescriptiveRe, 'helpContent.js combat 主题画面修改提示应保持中性事实陈述')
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
import os, sys, time, threading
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
# 预生成合成帧避免每次采样反复分配 1920x1080 大图放大共享构建机调度抖动
frame_intl_old = make_frame(text_variant='old', tray_bright=240, bg_luma=36, green_bar=False)
frame_intl_green = make_frame(text_variant='old', tray_bright=240, bg_luma=36, green_bar=True)
frame_intl_new = make_frame(text_variant='new', tray_bright=240, bg_luma=36, green_bar=False)
start_t = {'t': 0.0}
sample_times = []
new_samples_160 = []
def intl_capturer(rect, grabber=None):
    elapsed_ms = (time.monotonic() - start_t['t']) * 1000.0
    sample_times.append(elapsed_ms)
    if elapsed_ms < 160.0:
        cur = frame_intl_green if elapsed_ms >= 80.0 else frame_intl_old
    else:
        new_samples_160.append(elapsed_ms)
        cur = frame_intl_new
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
ci_slack_ms = 120.0 if os.environ.get('CI') else 15.0
assert ok is True and code is None, (ok, code, msg)
assert elapsed_160 >= 155.0, f'不应被托盘/暗底/绿血条在 55ms 提前骗醒，实际仅等待 {elapsed_160:.1f}ms (samples={sample_times})'
assert len(new_samples_160) == 1, f'160ms 正文重绘首次命中后应立即放行，实际新帧采样次数 {len(new_samples_160)} (samples={sample_times})'
assert elapsed_160 < 255.0 + ci_slack_ms, f'160ms 正文重绘后应立即放行，实际耗时 {elapsed_160:.1f}ms'

# 3. 模拟高延迟国际服回包（215ms 才刷新，略超 wait_ms=190ms）：触发顺延窗口并在 215ms 刷新后立刻放行，不等满 280ms
frame_slow_old = make_frame(text_variant='old', tray_bright=255, bg_luma=32)
frame_slow_new = make_frame(text_variant='new', tray_bright=255, bg_luma=32)
new_samples_215 = []
def slow_intl_capturer(rect, grabber=None):
    elapsed_ms = (time.monotonic() - start_t['t']) * 1000.0
    if elapsed_ms >= 215.0:
        new_samples_215.append(elapsed_ms)
        cur = frame_slow_new
    else:
        cur = frame_slow_old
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
assert len(new_samples_215) == 1, f'215ms 刷新首次命中后应立即放行，实际新帧采样次数 {len(new_samples_215)}'
assert elapsed_215 < 310.0 + ci_slack_ms, f'215ms 刷新后应及时放行，实际 {elapsed_215:.1f}ms'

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

# 1. run_roll 游戏未在前台 -> focus_lost，不带 OCR_FAILED
focus_events = []
focus_sess = mmr.MapMechanicRollerSession(
    {'preset': preset, 'playSoundOnStop': False},
    stop_event=threading.Event(),
    engine=object(),
    emit_fn=lambda ev, **kw: focus_events.append((ev, kw)),
    foreground_reader=lambda: (False, '', 'not-foreground', '', None),
    poe2_checker=lambda: (False, ''),
)
focus_res = focus_sess.run_roll()
assert focus_res['success'] is False and focus_res['stopCode'] == 'focus_lost'
assert focus_res.get('errorCode') is None
assert not any(ev == 'error' for ev, _ in focus_events)

orig_analyze = mmr.analyze_mechanic_frame
try:
    def boom_ocr(*_args, **_kwargs):
        raise RuntimeError('onnxruntime inference failed')
    mmr.analyze_mechanic_frame = boom_ocr

    # 2. run_roll OCR 识别异常 -> emit error 带 errorCode == OCR_FAILED / stopCode == ocr_failed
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

test('已移除卡片悬浮按钮与后台常驻截图监控：兼容旧配置、保留快捷键/主界面启停与顶部状态悬浮窗', async () => {
  const defCfg = createDefaultMechanicRollerConfig('cn')
  assert.equal('autoDetectCardButton' in defCfg, false)
  // 旧版本已持久化包含 autoDetectCardButton 的配置可平滑归一化忽略，不抛错
  const migrated = normalizeMechanicRollerConfig({ autoDetectCardButton: true, enabled: true })
  assert.equal('autoDetectCardButton' in migrated, false)
  assert.equal(migrated.enabled, true)

  setActivePinia(createPinia())
  const store = useMapMechanicRollerStore()
  assert.equal('autoDetectCardButton' in store.config, false)
  assert.equal(typeof store.setAutoDetectCardButton, 'undefined')

  const syncCalls = []
  const startCalls = []
  const stopCalls = []
  const controller = createMapMechanicRollerController({
    combatApi: {
      syncMechanicRollerRuntime: payload => {
        syncCalls.push(payload)
        return Promise.resolve({ success: true })
      },
      startMechanicRoller: payload => {
        startCalls.push(payload)
        return Promise.resolve({ success: true, status: { status: 'starting', running: true } })
      },
      stopMechanicRoller: () => {
        stopCalls.push(true)
        return Promise.resolve({ success: true, stopped: true })
      },
      prewarmMechanicRoller: () => Promise.resolve({ success: true, prewarmed: true }),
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
  assert.equal('autoDetectCardButton' in syncCalls.at(-1), false)

  // 快捷键 / 主界面原有启停路径完好
  const started = await controller.startMapMechanicRoller({ silent: true, triggerSource: 'shortcut' })
  assert.equal(started, true)
  assert.equal(startCalls.length, 1)
  assert.equal(startCalls[0].triggerSource, 'shortcut')

  await controller.stopMapMechanicRoller({ silent: true })
  assert.equal(stopCalls.length, 1)

  // UI、路由、窗口常量与 Python 脚本中均不再残留卡片悬浮按钮与后台常驻 Watcher
  const tabSrc = readRepo('src/domains/combat/MapMechanicRollerTab.vue')
  assert.doesNotMatch(tabSrc, /游戏内卡片悬浮按钮|autoDetectCardButton|setMapMechanicCardButtonEnabled/)
  assert.equal(fs.existsSync(path.join(ROOT, 'electron/modules/combat/mechanicCardOverlay.js')), false)
  assert.equal(fs.existsSync(path.join(ROOT, 'src/domains/combat/MechanicCardOverlayView.vue')), false)
  assert.equal('MECHANIC_CARD_OVERLAY_0' in WINDOW_TITLES, false)
  assert.equal('MECHANIC_CARD_OVERLAY_1' in WINDOW_TITLES, false)
  assert.equal(typeof WINDOW_TITLES.MECHANIC_ROLLER_FEEDBACK_OVERLAY, 'string')
  const pyRollerSrc = readRepo('src/assets/scripts/map_mechanic_roller.py')
  assert.doesNotMatch(pyRollerSrc, /class MechanicCardWatcher|set_watch|cards_detected/)
  assert.equal(
    serverChannelFailure(serverContext('international'), 'combat-mechanic-roll-sync-runtime', false, [{ enabled: false }]),
    null
  )

  // missing_currency 顶部横幅在检测到部分通货时应带出已识别通货名，便于排查
  const banner = buildMechanicFeedbackBanner({
    event: 'stopped',
    stopCode: 'missing_currency',
    lastStopCode: 'missing_currency',
    lastStopReason: '缺少对应通货（混沌石）',
    operations: 2,
    lastObservation: { currencies: [{ key: 'scouring', name: '重铸石' }] }
  })
  assert.equal(banner.tone, 'alert')
  assert.match(banner.detail, /重铸石/)

  controller.disposeMapMechanicRoller()
})

test('Python 4K 无卡极速粗筛、单卡/双卡检出与无通货槽零误报实跑验证', () => {
  const pyCheck = `
import json, sys, time
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/scripts'))})
import cv2, numpy as np
import map_mechanic_vision as v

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
    canvas[top_y:body_y1, x1:x2] = (18, 42, 68)
    cv2.rectangle(canvas, (x1, top_y), (x2, top_y + 4), (58, 168, 224), -1)
    cv2.rectangle(canvas, (x1, body_y1 - 4), (x2, body_y1), (58, 168, 224), -1)
    cv2.rectangle(canvas, (x1 + 10, top_y + 10), (x1 + 60, body_y1 - 10), (50, 155, 215), -1)
    cv2.rectangle(canvas, (x2 - 60, top_y + 10), (x2 - 10, body_y1 - 10), (50, 155, 215), -1)
    cv2.putText(canvas, 'HARVEST ROOT', (x1 + 145, top_y + 48), cv2.FONT_HERSHEY_SIMPLEX, 1.15, (115, 245, 255), 3, cv2.LINE_AA)
    canvas[body_y1:body_y2, x1:x2] = (8, 8, 10)
    for idx, line in enumerate(['85% increased Sacred Fauna spawn rate', 'Sacred Fauna have 40% increased Pack Size', 'Contains 6 additional Items', '120% increased Item Rarity']):
        cv2.putText(canvas, line, (x1 + 42, body_y1 + 62 + idx * 58), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (255, 136, 136), 2, cv2.LINE_AA)
    if with_tray:
        tray_y = body_y2 + 18
        for idx, key in enumerate(('alchemy', 'scouring', 'chaos')):
            sx = cx - 135 + idx * 100
            cv2.rectangle(canvas, (sx - 10, tray_y - 10), (sx + 82, tray_y + 82), (16, 16, 18), -1)
            paste_rgba(canvas, icon_map[key], sx, tray_y, 72)

# 1. 4K 无卡画面粗筛应快速返回 0 张（取多次迭代中位数抗共享 Runner 偶发抢占毛刺）
empty_limit_ms = ${process.env.CI ? 45.0 : 25.0}
rng = np.random.default_rng(7)
no_card = rng.integers(55, 175, (2160, 3840, 3), dtype=np.uint8)
assert v.detect_watchable_mechanic_cards(no_card) == []  # warmup
samples_ms = []
for _ in range(7):
    t0 = time.perf_counter()
    assert v.detect_watchable_mechanic_cards(no_card) == []
    samples_ms.append((time.perf_counter() - t0) * 1000.0)
median_empty_ms = sorted(samples_ms)[len(samples_ms) // 2]
assert median_empty_ms < empty_limit_ms, f'4K 无卡粗筛中位耗时过高: {median_empty_ms:.2f}ms (limit={empty_limit_ms:.1f}ms, samples={[round(x, 2) for x in samples_ms]})'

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

# 4. 无通货槽黑底文本干扰框返回 0 张（零误报）
no_tray_4k = np.full((2160, 3840, 3), 72, dtype=np.uint8)
draw_synthetic_4k_card(no_tray_4k, 1020, 560, with_tray=False)
draw_synthetic_4k_card(no_tray_4k, 2560, 600, with_tray=False)
assert v.detect_watchable_mechanic_cards(no_tray_4k, max_cards=2) == []

print(json.dumps({'ok': True, 'median_empty_ms': round(median_empty_ms, 2)}))
`
  const emptyLimitMs = process.env.CI ? 45.0 : 25.0
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 45000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
  assert.ok(parsed.median_empty_ms < emptyLimitMs)
})

test('P0-1: 旧 Worker 迟到 close/error/残余 stdout 事件绝不污染新 Worker 状态与互斥锁', async () => {
  const createdChildren = []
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
  manager.syncRuntimeConfig({ enabled: true, config: cfg, preset: cfg.presets[0] })

  const childA = await manager.ensureWorker()
  assert.equal(manager.getStatus().workerReady, true)
  assert.equal(childA.stdin.written.some(c => c.cmd === 'set_watch'), false, '不再发送后台常驻 set_watch')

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
  childA.stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', stopCode: 'runtime_error', reason: 'stale' })}\n`)
  childA.emit('error', new Error('stale worker error'))
  childA.emit('close', 1)
  await new Promise(resolve => setTimeout(resolve, 20))

  // 新 Worker B 的运行态、workerReady 与互斥锁必须完好无损
  assert.equal(manager.worker, childB)
  assert.equal(manager.getStatus().workerReady, true)
  assert.equal(manager.status, 'running')
  assert.equal(manager.lockHeld, true)
  assert.equal(lock.owner, 'map-mechanic-roller')

  await manager.cleanup()
})

test('P0-2: 管理员游戏零 UAC 只读预热 Worker 及启动开洗自动退役升级提权 Worker 闭环', async () => {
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

  let connectCalls = 0
  const manager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    automationLock: lock,
    elevatedAutomation: {
      hasActiveConnection: () => hasActiveHost,
      shouldUseElevatedHost: async () => needElevated,
      ensureConnected: async () => { connectCalls += 1; hasActiveHost = true; return { capabilities: ['mechanic-step-v1'] } },
      executeMechanicStep: async () => ({ state: 'parked', dispatchedPress: true }),
      cancelMechanicStep: async () => ({ success: true, inputReleased: true, hadActiveStep: false })
    },
    platform: 'win32',
    resolveScriptPath: () => 'fake_map_mechanic_roller.py',
    spawnOperation: opts => {
      spawnOpCalls.push(opts)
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
  manager.syncRuntimeConfig({ enabled: true, config: cfg, preset: cfg.presets[0] })

  // 1. 游戏以管理员运行且尚未连接提权 Host -> prewarm 零 UAC 走本地启动单一常驻 OCR Worker
  const preRes = await manager.prewarm({ primeOverlay: false, prewarmWorker: true })
  assert.equal(preRes.success, true)
  assert.equal(preRes.prewarmed, true)
  assert.equal(spawnOpCalls.length, 0, '预热期绝不能触发提权 spawnOperation 弹 UAC')
  assert.equal(fallbackCalls.length, 1)
  assert.equal(connectCalls, 0, '预热期绝不能弹 UAC 建连')
  const visionWorker = manager.worker
  const visionPid = visionWorker.pid
  assert.equal(manager.getStatus().visionInitCount, 1)

  // 2. 启动开洗（start）-> 仅建立提权 Host 输入连接，绝不杀掉或重建本地常驻 OCR Worker！
  const startRes = await manager.start({
    config: cfg,
    preset: cfg.presets[0],
    triggerSource: 'shortcut'
  })
  assert.equal(startRes.success, true)
  assert.equal(startRes.inputMode, 'elevated_host')
  assert.equal(connectCalls, 1, '开洗时按需建立提权 Host 输入连接')
  assert.equal(spawnOpCalls.length, 0, '绝不再经提权 Host 重拉 OCR Worker')
  assert.equal(fallbackCalls.length, 1, '本地 OCR Worker 仅启动一次')
  assert.equal(manager.worker, visionWorker, '必须复用同一个常驻 OCR Worker 实例')
  assert.equal(manager.worker.pid, visionPid, 'OCR Worker PID 必须严格保持不变')
  assert.equal(manager.getStatus().visionInitCount, 1, '模型初始化计数必须保持为 1')
  assert.equal(visionWorker.stdin.written.some(c => c.cmd === 'shutdown'), false, '绝不能销毁已预热的 OCR Worker')
  assert.equal(manager.lockHeld, true)
  const firstRoll = visionWorker.stdin.written.find(c => c.cmd === 'roll')
  assert.ok(firstRoll && firstRoll.inputMode === 'elevated_host', '应向单一视觉 Worker 下发 elevated_host 输入模式')

  // 3. 已有活跃提权 Host 时再次开洗直接复用 Host 连接与同一个视觉 Worker
  visionWorker.stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', stopCode: 'matched', reason: '达标', operations: 3 })}\n`)
  await new Promise(resolve => setTimeout(resolve, 15))
  const secondStart = await manager.start({ config: cfg, preset: cfg.presets[0] })
  assert.equal(secondStart.success, true)
  assert.equal(connectCalls, 1, '已连接 Host 时直接复用连接')
  assert.equal(manager.worker.pid, visionPid)
  assert.equal(manager.getStatus().visionInitCount, 1)

  await manager.cleanup()
})

test('P1-4: 时序与急停热键实时同步、冷启动取消与急停热键回落 feedbackOverlay 配置', async () => {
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
        return Promise.resolve({ success: true })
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

  // 验证 manager.updateAutomationTiming 刷新 runtimeConfig 且快捷键启动下发新时序
  const written = []
  const mgr = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    feedbackOverlay: {
      showForStatus: () => {},
      clearHighlights: () => {},
      resolveEmergencyStopShortcut: () => 'F7'
    },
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
  mgr.syncRuntimeConfig({ enabled: true, config: cfg, preset: cfg.presets[0], automationTiming: { operationDelayMs: 40 } })
  mgr.updateAutomationTiming({ operationDelayMs: 95, fixedTiming: { buttonHoldMs: 28 } })
  const startRes = await mgr.start({ config: cfg, preset: cfg.presets[0] })
  assert.equal(startRes.success, true)
  assert.equal(mgr.emergencyStopShortcut, 'F7')
  const rollCmd = written.find(c => c.cmd === 'roll')
  assert.equal(rollCmd.config.operation_delay_ms, 95)
  assert.equal(rollCmd.config.fixed_timing.button_hold_ms, 28)
  await mgr.cleanup()

  const visionSrc = readRepo('src/assets/scripts/map_mechanic_vision.py')
  assert.doesNotMatch(visionSrc, /hard_sb_cap\s*<\s*sb/)
})

test('P0-3 & P1-3: Python emit 原子锁、4K 暗黑普通白卡/中文未鉴定卡与抗干扰检出', () => {
  const pyRegression = `
import io, json, sys, time, threading
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/scripts'))})
import cv2, numpy as np
import poe_runtime_common as common
import map_mechanic_vision as v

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

# 2. P1-3: 4K 暗黑背景普通白卡 + 中文 3 字未鉴定卡 + 同 ROI 干扰框 + 4K 亮/暗无卡耗时 < 15ms
templates = v.load_currency_templates()
icon_map = {k: art for k, _name, art in templates}

def paste_rgba(canvas, rgba, x, y, size):
    w = max(8, int(round(size * rgba.shape[1] / rgba.shape[0])))
    scaled = cv2.resize(rgba, (w, size), interpolation=cv2.INTER_AREA)
    alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
    roi = canvas[y:y+size, x:x+w].astype(np.float32)
    canvas[y:y+size, x:x+w] = np.clip(scaled[:, :, :3].astype(np.float32) * alpha + roi * (1.0 - alpha), 0, 255).astype(np.uint8)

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

empty_limit_ms = ${process.env.CI ? 45.0 : 25.0}
rng = np.random.default_rng(19)
bright_empty = rng.integers(60, 185, (2160, 3840, 3), dtype=np.uint8)
dark_empty = rng.integers(5, 34, (2160, 3840, 3), dtype=np.uint8)
times = {}
for label, frame in (('bright_empty', bright_empty), ('dark_empty', dark_empty)):
    assert v.detect_watchable_mechanic_cards(frame) == []  # warmup
    samples_ms = []
    for _ in range(7):
        t0 = time.perf_counter()
        assert v.detect_watchable_mechanic_cards(frame) == []
        samples_ms.append((time.perf_counter() - t0) * 1000.0)
    median_ms = sorted(samples_ms)[len(samples_ms) // 2]
    assert median_ms < empty_limit_ms, f'{label} 中位耗时超限: {median_ms:.2f}ms (limit={empty_limit_ms:.1f}ms, samples={[round(x, 2) for x in samples_ms]})'
    times[label] = round(median_ms, 2)

print(json.dumps({'ok': True, 'times': times}))
`
  const emptyLimitMs = process.env.CI ? 45.0 : 25.0
  const out = execFileSync(PYTHON_EXE, ['-c', pyRegression], { encoding: 'utf8', timeout: 45000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
  assert.ok(parsed.times.bright_empty < emptyLimitMs)
  assert.ok(parsed.times.dark_empty < emptyLimitMs)
})

test('Python 侧复杂亮沙地单行卡片抗截断/防删正文回归', () => {
  const pyCheck = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/scripts'))})
import cv2, numpy as np
import map_mechanic_vision as v

templates = v.load_currency_templates()
icon_map = {k: art for k, _name, art in templates}

def paste_rgba(canvas, rgba, x, y, size):
    w = max(8, int(round(size * rgba.shape[1] / rgba.shape[0])))
    scaled = cv2.resize(rgba, (w, size), interpolation=cv2.INTER_AREA)
    alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
    roi = canvas[y:y+size, x:x+w].astype(np.float32)
    canvas[y:y+size, x:x+w] = np.clip(scaled[:, :, :3].astype(np.float32) * alpha + roi * (1.0 - alpha), 0, 255).astype(np.uint8)

sand = np.full((2160, 3840, 3), (72, 118, 152), dtype=np.uint8)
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
sand[by1:by2, x1:x2] = (34, 34, 38)
cv2.rectangle(sand, (x1, by2 - 2), (x2, by2), (120, 120, 128), -1)
cv2.putText(sand, 'Guarded by Sacred Fauna', (x1 + 115, by1 + 54), cv2.FONT_HERSHEY_SIMPLEX, 0.92, (255, 145, 145), 2, cv2.LINE_AA)
orb_x = (x1 + x2) // 2 - 38
orb_y = by2 + 16
cv2.rectangle(sand, (orb_x - 10, orb_y - 10), (orb_x + 86, orb_y + 86), (14, 14, 16), -1)
paste_rgba(sand, icon_map['alchemy'], orb_x, orb_y, 76)

cards_pre = v.detect_watchable_mechanic_cards(sand, use_fast_prefilter=True)
cards_full = v.detect_watchable_mechanic_cards(sand, use_fast_prefilter=False)
assert len(cards_pre) == 1 and len(cards_full) == 1, (cards_pre, cards_full)
assert abs(cards_pre[0]['cardRegion']['width'] - card_w) <= 32, f'不得截断半卡: {cards_pre[0]}'
assert abs(cards_pre[0]['center']['x'] - cards_full[0]['center']['x']) <= 18, (cards_pre[0], cards_full[0])

sand_bright = np.clip(sand.astype(np.int16) + 6, 0, 255).astype(np.uint8)
cards_bright = v.detect_watchable_mechanic_cards(sand_bright, use_fast_prefilter=True)
assert len(cards_bright) == 1, cards_bright

print(json.dumps({'ok': True}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 30000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('Python 侧负样本零误检、红褐沙地三行未鉴定卡与双行金标 5 行词条抗截断回归', () => {
  const pyCheck = `
import json, sys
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
neg_empty = sand_bg.copy()
cv2.polylines(neg_empty, [np.array([[420, 260], [680, 180], [920, 460], [640, 720]], dtype=np.int32)], False, (235, 165, 120), 3)
for cx, cy, col in [(700, 400, (80, 215, 250)), (860, 350, (240, 140, 130)), (620, 480, (60, 60, 225)), (980, 440, (210, 110, 215))]:
    cv2.circle(neg_empty, (cx, cy), 34, col, -1)
assert v.detect_watchable_mechanic_cards(neg_empty, max_cards=4) == []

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

neg_town = np.full((H, W, 3), (34, 40, 48), dtype=np.uint8)
cv2.rectangle(neg_town, (40, 140), (540, 780), (14, 14, 16), -1)
for idx, k in enumerate(('wisdom', 'transmutation', 'alchemy', 'scouring', 'chaos', 'vaal')):
    gx = 80 + (idx % 3) * 130
    gy = 200 + (idx // 3) * 120
    cv2.rectangle(neg_town, (gx - 6, gy - 6), (gx + 44, gy + 44), (10, 10, 12), -1)
    paste_rgba(neg_town, icon_map[k], gx, gy, 38)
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

print(json.dumps({'ok': True}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 45000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('最大化窗口 3864x2100 黑框+小地图蓝线+右侧HUD+绿紫特效下首轮ROI、单帧保活、负样本零误检及诊断落盘', async () => {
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

W, H = 3864, 2100
bounds = {'left': -12, 'top': -12, 'right': 3852, 'bottom': 2088}
canvas = np.zeros((H, W, 3), dtype=np.uint8)
canvas[:, 3852:] = (30, 30, 30)
canvas[12:2088, 12:3852] = (52, 82, 138)
canvas[12:48, 12:3852] = (242, 242, 242)
canvas[48:2088, 3260:3852] = (14, 14, 18)
canvas[1080:1680, 2550:3260] = (22, 24, 28)

font_title = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 34)
font_body = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 28)

cv2.polylines(canvas, [np.array([[1100, 620], [1820, 480], [2390, 820], [2020, 1260], [1480, 1180]], dtype=np.int32)], False, (235, 162, 138), 5)
cv2.circle(canvas, (1860, 1240), 210, (92, 210, 115), -1)
cv2.circle(canvas, (2140, 1160), 140, (210, 96, 198), -1)
cv2.circle(canvas, (2060, 960), 110, (68, 142, 232), -1)

pil_bg = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
draw_bg = ImageDraw.Draw(pil_bg)
for i in range(8):
    draw_bg.text((3290, 420 + i * 48), '怪物造成的 141% 额外物理伤害', font=font_body, fill=(136, 136, 255))
neg_frame = cv2.cvtColor(np.array(pil_bg), cv2.COLOR_RGB2BGR)

assert v.detect_watchable_mechanic_cards(neg_frame, max_cards=4) == [], '最大化窗口无卡负样本必须 0 误检'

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

watch = v.detect_watchable_mechanic_cards(pos_frame, max_cards=2)
assert len(watch) == 1 and watch[0]['rarity'] == 'rare', f'定位漏检: {watch}'
assert set(watch[0]['currencyKeys']) >= {'chaos', 'scouring'}, watch[0]
cr0 = watch[0]['cardRegion']
card_screen_region = {
    'left': bounds['left'] + cr0['x'],
    'top': bounds['top'] + cr0['y'],
    'width': cr0['width'],
    'height': cr0['height'],
}
anchor_screen = {
    'x': bounds['left'] + watch[0]['center']['x'],
    'y': bounds['top'] + watch[0]['center']['y'],
}

win_cr = r._screen_rect_to_window_card_region(card_screen_region, bounds)
assert win_cr is not None and abs(win_cr['x'] - cr0['x']) <= 1 and abs(win_cr['y'] - cr0['y']) <= 1, win_cr

# 1. 带 initial cardRegion 启动时首轮走局部 ROI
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
        'anchor': anchor_screen,
        'cardRegion': card_screen_region,
    },
    stop_event=stop_ev,
    engine=_StubOcr(),
    emit_fn=lambda ev, **kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'game-foreground', 'pathofexilesteam.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: (anchor_screen['x'], anchor_screen['y']),
    cursor_setter=lambda x, y: True,
    click_sender=lambda hold, settle: stop_ev.set(),
    frame_capturer=_capturer,
)
res = session.run_roll()
assert res['stopCode'] == 'user_stopped' and res['operations'] == 1, res
assert capture_rects and capture_rects[0]['width'] < W and capture_rects[0]['height'] < H, capture_rects[0]

# 2. 首帧瞬时遮挡 miss 后第 2 轮保留局部 ROI 并精准续接
capture_calls = {'n': 0}
def _flaky_capturer(rect, grabber=None):
    capture_calls['n'] += 1
    lx = max(0, int(rect['left']) - bounds['left'])
    ly = max(0, int(rect['top']) - bounds['top'])
    rw, rh = int(rect['width']), int(rect['height'])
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
        'anchor': anchor_screen,
        'cardRegion': card_screen_region,
    },
    stop_event=stop_ev2,
    engine=_StubOcr(),
    emit_fn=lambda ev, **kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'game-foreground', 'pathofexilesteam.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: (anchor_screen['x'], anchor_screen['y']),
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

  // 3. MapMechanicRollerManager 异常停机（card_lost 与 missing_currency）均应诊断落盘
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
  manager.syncRuntimeConfig({ enabled: true, config: { ...createDefaultMechanicRollerConfig('cn'), enabled: true } })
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
      diagnostic: { triggerSource: 'shortcut', usedInitialRoi: true, notFoundStreak: 3 }
    })}\n`)
    await new Promise(resolve => setTimeout(resolve, 20))

    manager.status = 'running'
    manager.rollCommandSent = true
    childRef.stdout.write(`EVENT ${JSON.stringify({
      event: 'stopped',
      stopCode: 'missing_currency',
      reason: '缺少对应通货（混沌石）',
      operations: 1,
      diagnostic: { triggerSource: 'shortcut', rarity: 'rare', currencyKeys: ['scouring'], lockedIconSize: 76 }
    })}\n`)
    await new Promise(resolve => setTimeout(resolve, 20))

    assert.equal(fs.existsSync(diagPath), true, 'card_lost / missing_currency 应写入诊断日志')
    const lines = fs.readFileSync(diagPath, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.equal(lines.length, 2)
    assert.equal(lines[0].stopCode, 'card_lost')
    assert.equal(lines[0].anchor?.x, 2700)
    assert.equal(lines[1].stopCode, 'missing_currency')
    assert.deepEqual(lines[1].diagnostic?.currencyKeys, ['scouring'])
  } finally {
    await manager.cleanup()
    fs.rmSync(diagDir, { recursive: true, force: true })
  }
})

test('洗词提速与通货误判修复回归：多尺寸DIB缓存、锚点直达定位、重绘探针ROI帧复用、跨通货icon缩放与缺通货全屏复核', () => {
  const pyCheck = `
import json, sys, threading
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/scripts'))})
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
import poe_runtime_common as common
import map_mechanic_vision as v
import map_mechanic_roller as r

# 1. Win32SrcCopyCapturer 多尺寸 LRU DIB 缓存：ROI/Probe/Full 切换不反复销毁重建，close() 完整释放
if sys.platform == 'win32':
    cap = common.Win32SrcCopyCapturer()
    try:
        for sz in ((32, 32), (64, 48), (96, 64), (32, 32), (64, 48)):
            img = cap.grab({'left': 0, 'top': 0, 'width': sz[0], 'height': sz[1]})
            assert (img.width, img.height) == sz and np.asarray(img).shape[:2] == (sz[1], sz[0])
        assert len(cap._dib_cache) == 3, len(cap._dib_cache)
    finally:
        cap.close()
    assert len(cap._dib_cache) == 0

# 2. 构造 4K (3864x2100) 稀有双行 5 行词条卡片（含 chaos 70px + scouring 66px 通货格）
templates = v.load_currency_templates()
icon_map = {k: art for k, _name, art in templates}

def paste_rgba(canvas, rgba, x, y, size):
    w = max(8, int(round(size * rgba.shape[1] / rgba.shape[0])))
    scaled = cv2.resize(rgba, (w, size), interpolation=cv2.INTER_AREA)
    alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
    roi = canvas[y:y+size, x:x+w].astype(np.float32)
    canvas[y:y+size, x:x+w] = np.clip(scaled[:, :, :3].astype(np.float32) * alpha + roi * (1.0 - alpha), 0, 255).astype(np.uint8)

W, H = 3864, 2100
bounds = {'left': -12, 'top': -12, 'right': 3852, 'bottom': 2088}
base_frame = np.full((H, W, 3), (44, 62, 92), dtype=np.uint8)
rx1, ry1, rcw, rhh, rbh = 1600, 440, 740, 104, 340
rx2, rby1, rby2 = rx1 + rcw, ry1 + rhh, ry1 + rhh + rbh
base_frame[ry1:rby1, rx1:rx2] = (18, 42, 68)
cv2.rectangle(base_frame, (rx1, ry1), (rx2, ry1 + 6), (58, 168, 224), -1)
cv2.rectangle(base_frame, (rx1, rby1 - 6), (rx2, rby1), (58, 168, 224), -1)
cv2.rectangle(base_frame, (rx1 + 10, ry1 + 10), (rx1 + 68, rby1 - 10), (52, 155, 215), -1)
cv2.rectangle(base_frame, (rx2 - 68, ry1 + 10), (rx2 - 10, rby1 - 10), (52, 155, 215), -1)
base_frame[rby1:rby2, rx1:rx2] = (14, 14, 16)
font_title = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 34)
font_body = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 28)
pil = Image.fromarray(cv2.cvtColor(base_frame, cv2.COLOR_BGR2RGB))
draw = ImageDraw.Draw(pil)
draw.text((rx1 + 290, ry1 + 8), '野性 橡木', font=font_title, fill=(255, 255, 119))
draw.text((rx1 + 295, ry1 + 52), '原始根须', font=font_title, fill=(255, 255, 119))
lines_a = [
    '由神圣动物守卫',
    '遭遇战完成时释放的荒林鬼灵提高 78%',
    '神圣动物受到 2997 个额外荒林鬼灵影响',
    '额外 10 群神圣动物',
    '神圣动物有 54% 几率掉落额外 1 件非传奇装备',
]
for idx, ln in enumerate(lines_a):
    draw.text((rx1 + 30, rby1 + 16 + idx * 60), ln, font=font_body, fill=(136, 136, 255))
frame_a = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)
rcx = (rx1 + rx2) // 2
for idx, (k, sz) in enumerate([('chaos', 70), ('scouring', 66)]):
    ox = rcx - 88 + idx * 102
    oy = rby2 + 20
    cv2.rectangle(frame_a, (ox - 10, oy - 10), (ox + 82, oy + 82), (14, 14, 16), -1)
    paste_rgba(frame_a, icon_map[k], ox, oy, sz)

# 生成洗词后重绘帧（词缀文字有明显变化，让重绘探针立刻命中）
frame_b = frame_a.copy()
frame_b[rby1 + 70:rby2 - 12, rx1 + 24:rx2 - 24] = (14, 14, 16)
pil_b = Image.fromarray(cv2.cvtColor(frame_b, cv2.COLOR_BGR2RGB))
draw_b = ImageDraw.Draw(pil_b)
for idx, ln in enumerate([
    '神圣动物生成率提高 118%',
    '神圣动物有 75% 几率掉落额外通货物品',
    '遭遇战完成时释放的荒林鬼灵提高 92%',
    '额外 14 群神圣动物',
]):
    draw_b.text((rx1 + 30, rby1 + 78 + idx * 60), ln, font=font_body, fill=(136, 136, 255))
frame_b = cv2.cvtColor(np.array(pil_b), cv2.COLOR_RGB2BGR)

# 3. 锚点直达定位 + 跨通货 hint_icon_size（78=点金 / 76=知识 -> 70=混沌 & 66=重铸）均不漏混沌石
anchor_local = (rcx, ry1 + (rhh + rbh) // 2)
loc = v.locate_mechanic_card(frame_a, anchor=anchor_local, full_frame_size=(W, H))
assert loc is not None and loc['rarity'] == 'rare', loc
tr = loc['trayRegion']
tray_crop = frame_a[tr['y']:tr['y']+tr['height'], tr['x']:tr['x']+tr['width']]
for hint_sz in (66, 70, 76, 78):
    icons = v.detect_currency_icons_in_tray(
        tray_crop,
        frame_height=H,
        hint_icon_size=hint_sz,
    )
    keys = {ic['key'] for ic in icons}
    assert keys >= {'chaos', 'scouring'}, f'hint_icon_size={hint_sz} 不得漏检混沌石/重铸石: {icons}'

# 4. 首帧 + 三次重绘预取。只替换洗词模块时钟，保留实际识别、复验和抓帧，避免机器负载随机跨过 60ms。
from unittest.mock import patch

class RollClock:
    now = 100.0

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds

analyze = r._call_analyze_frame
for analysis_ms in (30, 75):
    clock = RollClock()

    def timed_analyze(*args, **kwargs):
        clock.sleep(analysis_ms / 1000)
        return analyze(*args, **kwargs)

    state = {'caps': 0, 'clicked': 0, 'guards': []}
    def _capturer(rect, grabber=None):
        state['caps'] += 1
        src = frame_a if (state['clicked'] % 2 == 0) else frame_b
        lx = max(0, int(rect['left']) - bounds['left'])
        ly = max(0, int(rect['top']) - bounds['top'])
        rw, rh = int(rect['width']), int(rect['height'])
        if rw < rcw and rh < rbh:
            # 复验小块必须对准合成图中第一格混沌石，不能把正文重抓算作安全复验。
            assert abs(lx + rw / 2 - (rcx - 88 + 35)) <= 4
            assert abs(ly + rh / 2 - (rby2 + 20 + 35)) <= 4
            state['guards'].append(state['clicked'])
        return np.ascontiguousarray(src[ly:min(H, ly + rh), lx:min(W, lx + rw)])

    _stub_pools = [
        ['额外 10 群神圣动物', '区域怪物伤害提高 30%'],
        ['物品数量提高 42%', '怪物暴击率提高 65%'],
        ['额外包含 2 个命运卡', '神圣动物生成率提高 70%'],
        ['怪物移动速度提高 25%', '额外包含 3 个通货物品'],
    ]
    class _StubOcr:
        def __call__(self, img, **kw):
            pair = _stub_pools[state["clicked"] % len(_stub_pools)]
            return ([
                [[[0, 0], [120, 0], [120, 20], [0, 20]], pair[0], 0.99],
                [[[0, 24], [140, 24], [140, 44], [0, 44]], pair[1], 0.99],
            ], 0.0)

    stop_ev = threading.Event()
    def _click_and_stop(hold, settle):
        state['clicked'] += 1
        if state['clicked'] >= 3:
            stop_ev.set()
    session = r.MapMechanicRollerSession(
        {
            'preset': {
                'strategy': 'chaos',
                'autoIdentify': True,
                'targetGroups': [{'id': 'g1', 'name': 't', 'minMatchCount': 1, 'rules': [{'keyword': '不会命中的词缀', 'minValue': None}]}],
                'blacklist': [],
            },
            'stopOnMouseMove': False,
            'afterClickDelayMs': 90,
            'maxNotFoundRounds': 3,
            'playSoundOnStop': False,
            'anchor': {'x': bounds['left'] + rcx, 'y': bounds['top'] + anchor_local[1]},
        },
        stop_event=stop_ev,
        engine=_StubOcr(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, 'Path of Exile', 'game-foreground', 'pathofexilesteam.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: (bounds['left'] + rcx, bounds['top'] + anchor_local[1]),
        cursor_setter=lambda x, y: True,
        click_sender=_click_and_stop,
        frame_capturer=_capturer,
    )
    with patch.object(r, 'time', clock), patch.object(r, '_call_analyze_frame', timed_analyze):
        res = session.run_roll()
    assert res['stopCode'] == 'user_stopped' and res['operations'] == state['clicked'] == 3, res
    # 取消首击与快速帧跳过复验：3 次点击前均须执行实时微块复验，且非复验抓帧仅首帧 + 3 次重绘
    assert state['guards'] == [0, 1, 2], f'每击（含首击）前必须复验通货: {state}'
    assert state['caps'] - len(state['guards']) <= 5, f'ROI 帧复用未生效，非复验抓帧过多: {state}'

# 5. 验证局部 ROI 过浅裁切通货格导致缺 chaos 时，missing_currency 自动全屏全尺度复核并成功点中 chaos
cropped_calls = {'full_rescans': 0, 'clicked': 0}
def _clipped_roi_capturer(rect, grabber=None):
    lx = max(0, int(rect['left']) - bounds['left'])
    ly = max(0, int(rect['top']) - bounds['top'])
    rw, rh = int(rect['width']), int(rect['height'])
    if (rw < W or rh < H) and rw > 260:
        # 故意把追踪 ROI 内 chaos 槽抹黑（模拟局部 ROI 裁切或特效遮挡），仅留 scouring；保留小微块实时复验的真实画面
        patch = np.ascontiguousarray(frame_a[ly:min(H, ly + rh), lx:min(W, lx + rw)].copy())
        chaos_x1 = max(0, (rcx - 98) - lx)
        chaos_x2 = min(patch.shape[1], (rcx - 6) - lx)
        chaos_y1 = max(0, (rby2 + 10) - ly)
        chaos_y2 = min(patch.shape[0], (rby2 + 105) - ly)
        if chaos_x2 > chaos_x1 and chaos_y2 > chaos_y1:
            patch[chaos_y1:chaos_y2, chaos_x1:chaos_x2] = (14, 14, 16)
        return patch
    cropped_calls['full_rescans'] += 1
    return np.ascontiguousarray(frame_a[ly:min(H, ly + rh), lx:min(W, lx + rw)])

stop_ev3 = threading.Event()
session3 = r.MapMechanicRollerSession(
    {
        'preset': {
            'strategy': 'chaos',
            'autoIdentify': True,
            'targetGroups': [{'id': 'g1', 'name': 't', 'minMatchCount': 1, 'rules': [{'keyword': '不会命中的词缀', 'minValue': None}]}],
            'blacklist': [],
        },
        'maxOperations': 2,
        'stopOnMouseMove': False,
        'afterClickDelayMs': 80,
        'maxNotFoundRounds': 3,
        'playSoundOnStop': False,
        'anchor': {'x': bounds['left'] + rcx, 'y': bounds['top'] + anchor_local[1]},
        'cardRegion': {'left': bounds['left'] + rx1, 'top': bounds['top'] + ry1, 'width': rcw, 'height': rhh + rbh},
    },
    stop_event=stop_ev3,
    engine=_StubOcr(),
    emit_fn=lambda ev, **kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'game-foreground', 'pathofexilesteam.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: (bounds['left'] + rcx, bounds['top'] + anchor_local[1]),
    cursor_setter=lambda x, y: True,
    click_sender=lambda hold, settle: (cropped_calls.__setitem__('clicked', cropped_calls['clicked'] + 1), stop_ev3.set()),
    frame_capturer=_clipped_roi_capturer,
)
res3 = session3.run_roll()
assert res3['stopCode'] == 'user_stopped' and res3['operations'] == 1, res3
assert cropped_calls['full_rescans'] >= 1, f'缺通货前未触发全屏全尺度复核: {cropped_calls}'

print(json.dumps({'ok': True, 'caps': state['caps'], 'full_rescans': cropped_calls['full_rescans']}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 45000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('战斗光影特效抗干扰回归：亮漂移防分隔线腰斩、绿色/橙色光效通货边缘匹配、多帧突发复核与失败ROI限量留证', async () => {
  const snapDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-mech-snaps-'))
  try {
    const pyCheck = `
import json, os, sys, threading, time
from pathlib import Path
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

# 构造 4K 稀有双行 5 行词条卡（含守卫行下方金色分隔线 dy≈178）
W, H = 3864, 2100
bounds = {'left': -12, 'top': -12, 'right': 3852, 'bottom': 2088}
bg = np.full((H, W, 3), (48, 72, 118), dtype=np.uint8)
rx1, ry1, rcw, rhh, rbh = 2220, 640, 650, 106, 312
rx2, rby1, rby2 = rx1 + rcw, ry1 + rhh, ry1 + rhh + rbh
bg[ry1:rby1, rx1:rx2] = (18, 42, 68)
cv2.rectangle(bg, (rx1, ry1), (rx2, ry1 + 6), (58, 168, 224), -1)
cv2.rectangle(bg, (rx1, rby1 - 6), (rx2, rby1), (58, 168, 224), -1)
cv2.rectangle(bg, (rx1 + 10, ry1 + 10), (rx1 + 68, rby1 - 10), (52, 155, 215), -1)
cv2.rectangle(bg, (rx2 - 68, ry1 + 10), (rx2 - 10, rby1 - 10), (52, 155, 215), -1)
bg[rby1:rby2, rx1:rx2] = (18, 18, 22)
# 还原 PoE 稀有卡「由神圣动物守卫」下方的金色水平分隔线 (dy=178)
cv2.rectangle(bg, (rx1 + 24, ry1 + 176), (rx2 - 24, ry1 + 181), (58, 128, 162), -1)
font_title = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 34)
font_body = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 28)
pil = Image.fromarray(cv2.cvtColor(bg, cv2.COLOR_BGR2RGB))
draw = ImageDraw.Draw(pil)
draw.text((rx1 + 245, ry1 + 8), '野性 橡木', font=font_title, fill=(255, 255, 119))
draw.text((rx1 + 250, ry1 + 52), '原始根须', font=font_title, fill=(255, 255, 119))
draw.text((rx1 + 225, ry1 + 124), '由神圣动物守卫', font=font_body, fill=(136, 136, 255))
for idx, ln in enumerate([
    '额外生成 6 只稀有 3 阶神圣动物',
    '遭遇战完成时释放的荒林鬼灵提高 78%',
    '神圣动物受到 2997 个额外荒林鬼灵影响',
    '神圣动物掉落的命能数量提高 105%',
]):
    draw.text((rx1 + 32, ry1 + 196 + idx * 52), ln, font=font_body, fill=(136, 136, 255))
clean_frame = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)
rcx = (rx1 + rx2) // 2
for idx, (k, sz) in enumerate([('chaos', 70), ('scouring', 66)]):
    ox = rcx - 88 + idx * 102
    oy = rby2 + 20
    cv2.rectangle(clean_frame, (ox - 10, oy - 10), (ox + 82, oy + 82), (14, 14, 16), -1)
    paste_rgba(clean_frame, icon_map[k], ox, oy, sz)

anchor_local = (rcx, ry1 + (rhh + rbh) // 2)
class _StubOcr:
    def __call__(self, img, **kw):
        return ([[[[0, 0], [100, 0], [100, 20], [0, 20]], '神圣动物掉落的命能数量提高 105%', 0.99]], 0.0)
stub_ocr = _StubOcr()

# 1. 亮度 +15 / +30 漂移与通货区绿色/橙色大片技能光效均不得腰斩卡片或漏检混沌石
for label, aug in [
    ('add15', np.clip(clean_frame.astype(np.int16) + 15, 0, 255).astype(np.uint8)),
    ('add30', np.clip(clean_frame.astype(np.int16) + 30, 0, 255).astype(np.uint8)),
    ('tray_green_fx', cv2.addWeighted(clean_frame, 1.0, cv2.circle(np.zeros_like(clean_frame), (rcx, rby2 + 60), 140, (60, 220, 90), -1), 0.40, 0)),
    ('tray_orange_fx', cv2.addWeighted(clean_frame, 1.0, cv2.circle(np.zeros_like(clean_frame), (rcx, rby2 + 60), 140, (40, 140, 245), -1), 0.40, 0)),
    ('lower_green_fx', cv2.addWeighted(clean_frame, 1.0, cv2.circle(np.zeros_like(clean_frame), (rcx, ry1 + 290), 170, (70, 210, 90), -1), 0.25, 0)),
]:
    obs = v.analyze_mechanic_frame(aug, anchor=anchor_local, engine=stub_ocr, include_title_ocr=False, fast_skip_body_ocr=True)
    assert obs['found'] is True and obs['rarity'] == 'rare', (label, obs)
    assert 'chaos' in obs['currencyKeys'], (label, obs['currencyKeys'], obs['cardRegion'])
    assert obs['cardRegion']['height'] >= 280, (label, obs['cardRegion'])

# 2. 纯背景 + 大片绿/橙/白特效无卡负样本仍严格 0 误检
neg_fx = np.full((H, W, 3), (48, 72, 118), dtype=np.uint8)
cv2.circle(neg_fx, (rcx, ry1 + 220), 260, (65, 220, 95), -1)
cv2.circle(neg_fx, (rcx + 300, ry1 + 320), 220, (45, 145, 245), -1)
assert v.detect_watchable_mechanic_cards(neg_fx, max_cards=4) == []

# 3. 突发多帧复核：前 2 帧通货被完全遮挡、第 3 帧恢复 -> 突发复核命中混沌石并正常点击，不误报 missing_currency
occluded_tray = clean_frame.copy()
occluded_tray[rby2 + 4:rby2 + 120, rx1:rx2] = (120, 235, 130)
burst_calls = {'n': 0, 'clicked': 0}
def _burst_capturer(rect, grabber=None):
    burst_calls['n'] += 1
    src = occluded_tray if burst_calls['n'] <= 2 else clean_frame
    lx = max(0, int(rect['left']) - bounds['left'])
    ly = max(0, int(rect['top']) - bounds['top'])
    rw, rh = int(rect['width']), int(rect['height'])
    return np.ascontiguousarray(src[ly:min(H, ly + rh), lx:min(W, lx + rw)])

stop_ev = threading.Event()
sess = r.MapMechanicRollerSession(
    {
        'preset': {
            'strategy': 'chaos',
            'autoIdentify': True,
            'targetGroups': [{'id': 'g1', 'name': 't', 'minMatchCount': 1, 'rules': [{'keyword': '不会命中的词缀', 'minValue': None}]}],
            'blacklist': [],
        },
        'maxOperations': 2,
        'stopOnMouseMove': False,
        'afterClickDelayMs': 80,
        'maxMissingCurrencyRounds': 1,
        'playSoundOnStop': False,
        'anchor': {'x': bounds['left'] + rcx, 'y': bounds['top'] + anchor_local[1]},
    },
    stop_event=stop_ev,
    engine=stub_ocr,
    emit_fn=lambda ev, **kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'game-foreground', 'pathofexilesteam.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: (bounds['left'] + rcx, bounds['top'] + anchor_local[1]),
    cursor_setter=lambda x, y: True,
    click_sender=lambda hold, settle: (burst_calls.__setitem__('clicked', burst_calls['clicked'] + 1), stop_ev.set()),
    frame_capturer=_burst_capturer,
)
sess._interruptible_sleep = lambda _sec: (True, None, None)
res = sess.run_roll()
assert res['stopCode'] == 'user_stopped' and res['operations'] == 1, (res, burst_calls)

# 4. 真实持续缺通货停机 -> 自动保存失败帧 ROI 截图并严格限量保留 <= 20 张
snap_dir = ${JSON.stringify(snapDir)}
for i in range(22):
    p = Path(snap_dir) / f'20260101_0000{i:02d}_000_old_op0.jpg'
    p.write_bytes(b'old')
    os.utime(p, (1700000000 + i, 1700000000 + i))

def _always_missing_capturer(rect, grabber=None):
    lx = max(0, int(rect['left']) - bounds['left'])
    ly = max(0, int(rect['top']) - bounds['top'])
    rw, rh = int(rect['width']), int(rect['height'])
    return np.ascontiguousarray(occluded_tray[ly:min(H, ly + rh), lx:min(W, lx + rw)])

sess2 = r.MapMechanicRollerSession(
    {
        'preset': {
            'strategy': 'chaos',
            'autoIdentify': True,
            'targetGroups': [{'id': 'g1', 'name': 't', 'minMatchCount': 1, 'rules': [{'keyword': '不会命中的词缀', 'minValue': None}]}],
            'blacklist': [],
        },
        'maxOperations': 2,
        'stopOnMouseMove': False,
        'afterClickDelayMs': 80,
        'maxMissingCurrencyRounds': 1,
        'playSoundOnStop': False,
        'diagnosticDir': snap_dir,
        'triggerSource': 'card-overlay',
        'anchor': {'x': bounds['left'] + rcx, 'y': bounds['top'] + anchor_local[1]},
    },
    stop_event=threading.Event(),
    engine=stub_ocr,
    emit_fn=lambda ev, **kw: None,
    foreground_reader=lambda: (True, 'Path of Exile', 'game-foreground', 'pathofexilesteam.exe', bounds),
    poe2_checker=lambda: (False, ''),
    cursor_getter=lambda: (bounds['left'] + rcx, bounds['top'] + anchor_local[1]),
    cursor_setter=lambda x, y: True,
    click_sender=lambda hold, settle: None,
    frame_capturer=_always_missing_capturer,
)
sess2._interruptible_sleep = lambda _sec: (True, None, None)
res2 = sess2.run_roll()
assert res2['stopCode'] == 'missing_currency', res2
snap_path = (res2.get('diagnostic') or {}).get('failureSnapshotPath')
assert snap_path and Path(snap_path).is_file(), res2.get('diagnostic')
saved_img = cv2.imread(snap_path)
assert saved_img is not None and saved_img.shape[0] <= 960 and saved_img.shape[1] <= 1280, saved_img.shape
jpgs = list(Path(snap_dir).glob('*.jpg'))
assert len(jpgs) <= 20, len(jpgs)

print(json.dumps({'ok': True, 'snap': os.path.basename(snap_path), 'kept': len(jpgs)}))
`
    const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 45000 })
    const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
    assert.equal(parsed.ok, true)
    assert.ok(parsed.kept <= 20)

    // 5. MapMechanicRollerManager 将 diagnosticDir 注入 Python roll config
    const diagLogPath = path.join(snapDir, 'mechanic-roller-diagnostics.jsonl')
    const mgr = new MapMechanicRollerManager({
      python: { detectPythonPath: () => 'python' },
      diagnosticLogPath: diagLogPath
    })
    const cfg = createDefaultMechanicRollerConfig('cn')
    const pyCfg = mgr._buildPythonConfig({ config: cfg, preset: cfg.presets[0] })
    assert.equal(pyCfg.diagnosticDir, path.join(snapDir, 'mechanic-roller-failures'))
  } finally {
    fs.rmSync(snapDir, { recursive: true, force: true })
  }
})

test('玩法洗词 Python 运行时解析强校验 cv2/OCR 依赖，缺失时不回退无 cv2 解释器，就绪后清除残留 lastError', async () => {
  assert.deepEqual(
    [...MECHANIC_ROLLER_PYTHON_MODULES].sort(),
    ['cv2', 'mss', 'numpy', 'onnxruntime', 'rapidocr']
  )

  // 1. 存在 resolvePythonRuntimeAsync 时：必须携带完整依赖列表；缺失时绝不回退到 detectPythonPath()
  const requestedAsync = []
  let detectFallbackCalled = 0
  let spawnCount = 0
  const missingMgr = new MapMechanicRollerManager({
    python: {
      resolvePythonRuntimeAsync: async modules => {
        requestedAsync.push([...modules])
        return { ready: false, found: false, path: null, error: '未找到满足依赖的 Python 3（已检查 2 个候选）' }
      },
      detectPythonPath: () => {
        detectFallbackCalled += 1
        return 'C:\\Python311\\python.exe'
      }
    },
    elevatedAutomation: null,
    spawnOperation: () => {
      spawnCount += 1
      throw new Error('should not spawn')
    },
    fallbackSpawn: () => {
      spawnCount += 1
      throw new Error('should not spawn')
    }
  })
  missingMgr.syncRuntimeConfig({ enabled: true, config: { ...createDefaultMechanicRollerConfig('cn'), enabled: true } })

  const prewarmMissing = await missingMgr.prewarm({ primeOverlay: false, prewarmWorker: true })
  assert.equal(prewarmMissing.success, false)
  assert.equal(prewarmMissing.skipped, true)
  assert.equal(prewarmMissing.reason, 'python_unavailable')
  assert.match(prewarmMissing.error, /未找到满足依赖的 Python 3/)
  assert.deepEqual(requestedAsync[0], [...MECHANIC_ROLLER_PYTHON_MODULES])
  assert.equal(detectFallbackCalled, 0, 'resolvePythonRuntimeAsync 缺失依赖时绝不能回退到无校验 detectPythonPath')
  assert.equal(spawnCount, 0)

  await assert.rejects(
    () => missingMgr.ensureWorker(),
    /未找到满足依赖的 Python 3/
  )
  assert.equal(detectFallbackCalled, 0)
  assert.equal(spawnCount, 0)

  // 2. 仅存在 detectPythonPathWithModules 时：同样校验模块且不回退无校验 detectPythonPath
  const requestedSync = []
  const syncMissingMgr = new MapMechanicRollerManager({
    python: {
      detectPythonPathWithModules: modules => {
        requestedSync.push([...modules])
        return null
      },
      detectPythonPath: () => {
        detectFallbackCalled += 1
        return 'C:\\Python311\\python.exe'
      }
    },
    elevatedAutomation: null
  })
  syncMissingMgr.syncRuntimeConfig({ enabled: true, config: { ...createDefaultMechanicRollerConfig('cn'), enabled: true } })
  await assert.rejects(
    () => syncMissingMgr.ensureWorker(),
    /cv2.*rapidocr|未找到具备/
  )
  assert.deepEqual(requestedSync[0], [...MECHANIC_ROLLER_PYTHON_MODULES])
  assert.equal(detectFallbackCalled, 0)

  // 3. 解析到满足依赖的 Python 后正常启动，且收到 ready 时清空历史 lastError
  const spawnedPythons = []
  const okMgr = new MapMechanicRollerManager({
    python: {
      resolvePythonRuntimeAsync: async modules => {
        assert.deepEqual(modules, [...MECHANIC_ROLLER_PYTHON_MODULES])
        return { ready: true, found: true, path: 'C:\\runtime\\python.exe', source: 'prepared' }
      },
      detectPythonPath: () => 'C:\\Python311\\python.exe'
    },
    elevatedAutomation: null,
    resolveScriptPath: () => 'fake_map_mechanic_roller.py',
    spawnOperation: ({ pythonPath }) => {
      spawnedPythons.push(pythonPath)
      const child = new EventEmitter()
      child.pid = 7788
      child.killed = false
      child.exitCode = null
      child.stdin = new PassThrough()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.kill = () => {
        child.killed = true
        child.exitCode = 0
        child.emit('close', 0)
        return true
      }
      queueMicrotask(() => {
        child.stdout.write('EVENT {"event":"ready"}\n')
      })
      return child
    }
  })
  okMgr.syncRuntimeConfig({ enabled: true, config: { ...createDefaultMechanicRollerConfig('cn'), enabled: true } })
  okMgr.lastError = 'stale startup error'
  await okMgr.ensureWorker()
  assert.deepEqual(spawnedPythons, ['C:\\runtime\\python.exe'])
  assert.equal(okMgr.getStatus().workerReady, true)
  assert.equal(okMgr.getStatus().lastError, '')
  await okMgr.shutdown()
})

test('真实内置 python-runtime 端到端验证：解析到含 cv2 运行时并成功拉起 map_mechanic_roller.py worker', async (t) => {
  t.after(() => {
    pythonDetector.configurePythonRuntime({ isPackaged: false, resourcesPath: process.resourcesPath || '', env: process.env })
    pythonDetector.resetPythonRuntimeCache()
  })
  pythonDetector.configurePythonRuntime({ isPackaged: false, resourcesPath: '', env: {} })

  const resolved = await pythonDetector.resolvePythonRuntimeAsync([...MECHANIC_ROLLER_PYTHON_MODULES])
  assert.equal(resolved.ready, true, `预期找到包含 cv2/OCR 依赖的内置运行时，实际: ${JSON.stringify(resolved)}`)
  assert.equal(resolved.source, 'prepared')
  assert.match(resolved.path, /[\\/]\.runtime[\\/]python-runtime[\\/]python\.exe$/i)

  const mgr = new MapMechanicRollerManager({
    python: pythonDetector,
    elevatedAutomation: null
  })
  mgr.syncRuntimeConfig({ enabled: true, config: { ...createDefaultMechanicRollerConfig('cn'), enabled: true } })
  try {
    const prewarmRes = await mgr.prewarm({ primeOverlay: false, prewarmWorker: true })
    assert.equal(prewarmRes.success, true, `预期 worker 预热成功，实际: ${JSON.stringify(prewarmRes)}`)
    assert.equal(prewarmRes.prewarmed, true)
    assert.equal(mgr.getStatus().workerReady, true)
    assert.equal(mgr.getStatus().lastError, '')
  } finally {
    await mgr.shutdown()
  }
})

test('玩法洗词双服统一预设读写、63 条词库三语互转无损与页面移除「按服务器独立保存」徽章', t => {
  // 1. 全部 63 条词库标准模板均可唯一反查并实现 zh-CN / zh-TW / en 三语无损互转
  for (const item of MAP_MECHANIC_AFFIX_SUGGESTIONS) {
    assert.equal(localizeMechanicRuleKeyword(item.patternCn, 'en'), item.patternEn, `CN->EN 失败: ${item.id}`)
    assert.equal(localizeMechanicRuleKeyword(item.patternEn, 'zh-CN'), item.patternCn, `EN->CN 失败: ${item.id}`)
    assert.equal(localizeMechanicRuleKeyword(item.patternEn, 'zh-TW'), item.patternTw, `EN->TW 失败: ${item.id}`)
    assert.equal(localizeMechanicRuleKeyword(item.patternTw, 'zh-CN'), item.patternCn, `TW->CN 失败: ${item.id}`)
  }
  // 自定义非词库词条原样保留
  assert.equal(localizeMechanicRuleKeyword('自定义未知词缀 #%', 'en'), '自定义未知词缀 #%')

  // 2. 国服与国际服共享同一预设库本体，但单服启用状态与选中预设 ID 各自独立
  const storageMap = new Map()
  const prevStorage = globalThis.localStorage
  const prevWindow = globalThis.window
  globalThis.localStorage = {
    getItem: key => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, value) => storageMap.set(key, String(value)),
    removeItem: key => storageMap.delete(key)
  }
  t.after(() => {
    setGameLanguageContext({ serverId: 'cn', localizationStatus: null })
    if (prevStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prevStorage
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  })

  globalThis.window = { electronAPI: { serverContext: { id: 'cn' } } }
  setGameLanguageContext({ serverId: 'cn', localizationStatus: null })
  setActivePinia(createPinia())
  const cnStore = useMapMechanicRollerStore()
  cnStore.setEnabled(true)
  const cnCustom = cnStore.createPreset('双服共享自建方案')
  cnCustom.targetGroups[0].rules[0].keyword = '神圣动物掉落的命能数量提高 #%'
  cnCustom.targetGroups[0].rules[0].operator = '>='
  cnCustom.targetGroups[0].rules[0].value = 80
  cnStore.persist()

  // 切到国际服英文原版：立即看到国服新建的方案且词库词条自动切为英文，国际服启用状态保持关闭、选中项独立
  globalThis.window = { electronAPI: { serverContext: { id: 'international' } } }
  setGameLanguageContext({ serverId: 'international', localizationStatus: null })
  setActivePinia(createPinia())
  const intlStore = useMapMechanicRollerStore()
  assert.equal(intlStore.enabled, false)
  assert.equal(intlStore.config.activePresetId, UNIVERSAL_MECHANIC_PRESET_ID)
  assert.equal(intlStore.config.presets.length, 2)
  const sharedInIntl = intlStore.config.presets.find(item => item.id === cnCustom.id)
  assert.ok(sharedInIntl)
  assert.equal(sharedInIntl.name, '双服共享自建方案')
  assert.equal(sharedInIntl.targetGroups[0].rules[0].keyword, 'Sacred Fauna drop #% increased Quantity of Lifeforce')

  // 3. 页面已移除「按服务器独立保存」冗余徽章
  const tabSource = readRepo('src/domains/combat/MapMechanicRollerTab.vue')
  assert.doesNotMatch(tabSource, /按服务器独立保存/)
})

test('玩法洗词热键主进程直连启停、前置失败游戏内横幅与诊断留痕、局部同步防回滚', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-mech-hotkey-'))
  t.after(() => {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  })
  const diagLogPath = path.join(tmpDir, 'mechanic-roller-diagnostics.jsonl')

  class HotkeyFakeWorker extends EventEmitter {
    constructor() {
      super()
      this.pid = 77889
      this.killed = false
      this.exitCode = null
      this.stdout = new EventEmitter()
      this.stderr = new EventEmitter()
      this.commands = []
      this.stdin = {
        destroyed: false,
        write: chunk => {
          const cmd = JSON.parse(String(chunk).trim())
          this.commands.push(cmd)
          if (cmd.cmd === 'roll') {
            setImmediate(() => {
              this.stdout.emit('data', `EVENT ${JSON.stringify({ event: 'started', requestId: cmd.requestId })}\n`)
            })
          } else if (cmd.cmd === 'stop') {
            setImmediate(() => {
              this.stdout.emit('data', `EVENT ${JSON.stringify({
                event: 'stopped',
                stopCode: 'user_stopped',
                reason: '已手动停止',
                operations: 0
              })}\n`)
            })
          }
        }
      }
      setImmediate(() => {
        this.stdout.emit('data', `EVENT ${JSON.stringify({ event: 'ready', ready: true })}\n`)
      })
    }
    kill() {
      this.killed = true
      this.exitCode = 0
      this.emit('close', 0)
    }
  }

  let activeWorker = null
  const lock = new AutomationLock()
  const overlayEvents = []
  const statusEvents = []
  const manager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'fake-python.exe' },
    automationLock: lock,
    feedbackOverlay: {
      showForStatus: payload => overlayEvents.push(payload),
      clearHighlights: () => {},
      hide: () => {},
      close: () => {}
    },
    onStatus: payload => statusEvents.push(payload),
    resolveScriptPath: () => 'fake_script.py',
    spawnOperation: () => {
      activeWorker = new HotkeyFakeWorker()
      return activeWorker
    },
    diagnosticLogPath: diagLogPath
  })

  // 1. 尚无 runtimeConfig 时返回 handled=false，交由渲染进程兜底
  const fallbackRes = manager.toggleFromHotkey()
  assert.equal(fallbackRes.handled, false)
  assert.equal(fallbackRes.action, 'fallback')

  // 2. runtimeConfig 已同步但未开启 -> 明确游戏内提示并写入诊断日志
  const cfg = createDefaultMechanicRollerConfig()
  manager.syncRuntimeConfig({
    enabled: false,
    config: { ...cfg, enabled: false },
    preset: cfg.presets[0],
    emergencyStopShortcut: 'Alt+3'
  })
  const disabledToggle = manager.toggleFromHotkey()
  assert.equal(disabledToggle.handled, true)
  assert.equal(disabledToggle.action, 'rejected')
  const disabledRes = await disabledToggle.promise
  assert.equal(disabledRes.success, false)
  assert.match(disabledRes.error, /开启玩法洗词/)
  assert.ok(overlayEvents.some(e => e.event === 'error' && /开启玩法洗词/.test(e.error)))

  // 3. 已开启但互斥锁被其他模块占用 -> 弹出游戏内错误横幅且写入诊断日志
  overlayEvents.length = 0
  manager.syncRuntimeConfig({
    enabled: true,
    config: { ...cfg, enabled: true },
    preset: cfg.presets[0],
    emergencyStopShortcut: 'Alt+3'
  })
  lock.acquire('bag-stash')
  const lockedToggle = manager.toggleFromHotkey()
  assert.equal(lockedToggle.handled, true)
  assert.equal(lockedToggle.action, 'start')
  const lockedRes = await lockedToggle.promise
  assert.equal(lockedRes.success, false)
  assert.equal(lockedRes.busy, true)
  assert.ok(overlayEvents.some(e => e.event === 'error' && e.stopCode === 'lock_busy'))
  lock.release('bag-stash')

  // 4. 接入主进程 shortcut IPC 触发链路：即使主窗口不可用（null/最小化到托盘），按 F1 仍直接在主进程启停，不重复发往渲染层
  const shortcutIpcSource = readRepo('electron/modules/ipc/shortcut.js')
    .replace(/\r\n/g, '\n')
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\n/gm, '')
    .replace(/\bexport\s+(?=function)/g, '')
  const shortcutMgrSource = readRepo('electron/modules/shortcuts/manager.js')
    .replace(/\r\n/g, '\n')
    .replace(/^import\s+[\s\S]*?\sfrom\s+['"][^'"]+['"]\n/gm, '')
    .replace(/\bexport\s+(?=function|const)/g, '')
  const { toElectronAccelerator } = await import('../shared/electronAccelerator.js')
  const registeredHotkeys = new Map()
  const shortcutHandlers = new Map()
  const rendererMessages = []
  let startedCount = 0

  const mgrSandbox = {
    console,
    globalShortcut: {
      register: (acc, cb) => { registeredHotkeys.set(acc, cb); return true },
      unregister: acc => registeredHotkeys.delete(acc)
    },
    toElectronAccelerator,
    Map, Set, Object, Boolean, String, Array, JSON, Error, Number, RegExp
  }
  vm.runInNewContext(`${shortcutMgrSource}\nglobalThis.__m = { registerConfiguredShortcut, unregisterConfiguredShortcut, setConfiguredShortcuts, setScopeEnabled, setScopeActive, setCaptureSuspended, getScopeState, registerGlobalShortcut, unregisterGlobalShortcut }`, mgrSandbox)
  const ipcSandbox = {
    ipcMain: { handle: (ch, fn) => shortcutHandlers.set(ch, fn) },
    Map, Array, Object, Boolean, String, Promise
  }
  vm.runInNewContext(`${shortcutIpcSource}\nglobalThis.__reg = registerShortcutHandlers`, ipcSandbox)
  ipcSandbox.__reg(
    mgrSandbox.__m,
    {
      getMainWindow: () => ({
        isDestroyed: () => false,
        webContents: { send: (ch, ...args) => rendererMessages.push({ ch, args }) }
      })
    },
    {
      onTriggered: (key) => {
        if (key === 'mechanicRollStart') {
          return manager.toggleFromHotkey({ onStarted: () => { startedCount += 1 } })
        }
      }
    }
  )

  await shortcutHandlers.get('init-shortcuts-from-settings')({}, { end: 'Alt+3', mechanicRollStart: 'F1' })
  mgrSandbox.__m.setScopeActive(true)
  assert.equal(registeredHotkeys.has('F1'), true)

  // 第一次按 F1：主进程直接启动，不向渲染层重复发 shortcut-triggered
  registeredHotkeys.get('F1')()
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(manager.getStatus().running, true)
  assert.equal(startedCount, 1)
  assert.equal(activeWorker.commands.some(c => c.cmd === 'roll' && c.config?.triggerSource === 'hotkey'), true)
  assert.equal(rendererMessages.some(m => m.ch === 'shortcut-triggered' && m.args[0] === 'mechanicRollStart'), false)

  // 第二次按 F1：主进程直接停止
  registeredHotkeys.get('F1')()
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(manager.getStatus().running, false)

  // shutdown 后 runtimeConfig.enabled 自动置为 false，防止关闭后误触发
  await manager.shutdown()
  assert.equal(manager.runtimeConfig.enabled, false)

  // 诊断日志已记录拒绝与热键触发
  const diagLines = fs.readFileSync(diagLogPath, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.ok(diagLines.some(r => r.event === 'start_rejected' && r.reasonCode === 'disabled'))
  assert.ok(diagLines.some(r => r.event === 'start_rejected' && r.reasonCode === 'lock_busy'))
  assert.ok(diagLines.some(r => r.event === 'hotkey_toggle' && r.action === 'start'))
  assert.ok(diagLines.some(r => r.event === 'hotkey_toggle' && r.action === 'stop'))

  // 5. 开启玩法洗词刷新快捷键时传准 targetKey 避免被无关热键整表回滚，且 ipc/index.js 接入主进程热键直连
  const serviceSrc = readRepo('src/utils/mapMechanicRollerService.js')
  const ipcIndexSrc = readRepo('electron/modules/ipc/index.js')
  assert.match(serviceSrc, /updateShortcuts\(null,\s*\{\s*targetKey:\s*'mechanicRollStart'\s*\}\)/)
  assert.match(ipcIndexSrc, /if\s*\(key\s*===\s*'mechanicRollStart'\)\s*\{[\s\S]*toggleMechanicRollerFromHotkey\(/)
})

test('第二轮实机复现回归：未点进玩法洗词 Tab 时启动同步 await 就绪、高权限预热升权不卡死、且诊断日志记录触发通道', async () => {
  // 1. initMapMechanicRoller 必须 await syncMapMechanicRollerRuntime，避免启动后未点进玩法洗词 Tab 时 runtimeConfig 竞态为空
  const events = []
  let resolveSync
  const cfg = createDefaultMechanicRollerConfig()
  cfg.enabled = true
  const store = {
    config: cfg,
    running: false,
    workerReady: false,
    applyStatus: () => true,
    setWorkerWarming: () => {},
    $subscribe: () => () => {}
  }
  const controller = createMapMechanicRollerController({
    combatApi: {
      getMechanicRollerStatus: async () => ({ status: 'idle', running: false }),
      syncMechanicRollerRuntime: payload => new Promise(resolve => {
        events.push(['sync-start', payload.enabled])
        resolveSync = () => {
          events.push(['sync-done', payload.enabled])
          resolve({ success: true })
        }
      }),
      prewarmMechanicRoller: async options => {
        events.push(['prewarm', options])
        return { success: true, prewarmed: true }
      },
      onMechanicRollerStatus: () => () => {}
    },
    getStore: () => store,
    getSettings: () => ({ globalShortcuts: { end: 'Alt+3', mechanicRollStart: 'F1' } }),
    canUseGameInput: () => true
  })

  const initPromise = controller.initMapMechanicRoller()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(events, [['sync-start', true]], 'sync 未完成前 init 不应提前进入 prewarm')
  resolveSync()
  await initPromise
  assert.equal(events[1][0], 'sync-done')
  assert.equal(events[2][0], 'prewarm')

  // 2. 启动期零 UAC 预热的普通权限 Worker 仍在加载中，喝药拉起高权限 Host 后按 F1 立即淘汰旧普通 Worker 并直拉高权限 Worker（不白等普通预热）
  class SlowOrElevatedWorker extends EventEmitter {
    constructor(elevated, autoReady) {
      super()
      this.pid = elevated ? 99002 : 99001
      this.killed = false
      this.exitCode = null
      this.isRemoteElevated = elevated
      this.commands = []
      this.stdout = new PassThrough()
      this.stderr = new PassThrough()
      this.stdin = {
        destroyed: false,
        write: line => {
          const parsed = JSON.parse(String(line).trim())
          this.commands.push(parsed)
          if (parsed.cmd === 'roll') {
            queueMicrotask(() => {
              this.stdout.write(`EVENT ${JSON.stringify({ event: 'started', maxOperations: 100 })}\n`)
            })
          } else if (parsed.cmd === 'shutdown') {
            queueMicrotask(() => {
              this.exitCode = 0
              this.emit('close', 0)
            })
          }
          return true
        }
      }
      if (autoReady) {
        queueMicrotask(() => {
          this.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`)
        })
      }
    }
    kill() {
      this.killed = true
      this.exitCode = 0
      this.emit('close', 0)
      return true
    }
  }

  let hostConnected = false
  let singleWorker = null
  const diagLogPath = path.join(os.tmpdir(), `mechanic-v2-diag-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`)
  const mgr = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'fake-python.exe' },
    platform: 'win32',
    elevatedAutomation: () => ({
      hasActiveConnection: () => hostConnected,
      shouldUseElevatedHost: async () => true,
      executeMechanicStep: async () => ({ state: 'parked', dispatchedPress: true }),
      cancelMechanicStep: async () => ({ success: true, inputReleased: true, hadActiveStep: false })
    }),
    resolveScriptPath: () => 'fake_script.py',
    fallbackSpawn: () => {
      // 模拟单一本地 RapidOCR Worker 正在后台预热，稍后就绪
      singleWorker = new SlowOrElevatedWorker(false, false)
      return singleWorker
    },
    diagnosticLogPath: diagLogPath
  })

  // 未同步 runtimeConfig 时按热键也会落盘 fallback_no_runtime_config 诊断记录
  const preSync = mgr.toggleFromHotkey({ shortcutBackend: 'elevated-host' })
  assert.equal(preSync.handled, false)

  mgr.syncRuntimeConfig({
    enabled: true,
    config: cfg,
    preset: cfg.presets[0],
    emergencyStopShortcut: 'Alt+3'
  })

  // 后台发起零 UAC 单一本地预热（仍在 warming 中，未就绪）
  const prewarmPromise = mgr.prewarm({ primeOverlay: false, prewarmWorker: true })
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.ok(singleWorker && mgr.workerWarming === true)

  // 此时喝药已建立高权限 Host 连接，用户在管理员游戏前台按 F1：等待单一本地 Worker 预热就绪后直接复用并走 elevated_host 输入通道
  hostConnected = true
  const trig = mgr.toggleFromHotkey({ shortcutBackend: 'elevated-host' })
  assert.equal(trig.handled, true)
  assert.equal(trig.action, 'start')
  setTimeout(() => singleWorker.stdout.write(`EVENT ${JSON.stringify({ event: 'ready', processElevated: false })}\n`), 10)
  const startRes = await trig.promise
  assert.equal(startRes.success, true)
  assert.equal(startRes.inputMode, 'elevated_host')
  assert.ok(singleWorker.commands.some(c => c.cmd === 'roll' && c.inputMode === 'elevated_host'))
  assert.equal(singleWorker.exitCode, null, '第二批权限解耦后绝不淘汰已预热中的本地 OCR Worker')
  assert.equal(mgr.getStatus().visionInitCount, 1)
  await prewarmPromise

  const lines = fs.readFileSync(diagLogPath, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.ok(lines.some(r => r.event === 'hotkey_toggle' && r.action === 'fallback_no_runtime_config' && r.shortcutBackend === 'elevated-host'))
  assert.ok(lines.some(r => r.event === 'hotkey_toggle' && r.action === 'start' && r.shortcutBackend === 'elevated-host'))

  await mgr.cleanup()
  try { fs.unlinkSync(diagLogPath) } catch { /* ignore */ }
})

test('常驻防截屏稳定性：玩法洗词浮窗创建时一次性开启 setContentProtection(true)，全生命周期运行期绝不动态翻转切换', async () => {
  const createdWindows = []
  const timers = []
  const intervals = []

  class TrackingBrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.title = options.title || ''
      this.bounds = { x: 0, y: 0, width: options.width, height: options.height }
      this.closed = false
      this.visible = false
      this.events = []
      this.contentProtectionCalls = []
      this.ignoreMouseCalls = []
      this.sentMessages = []
      this.webContents = new EventEmitter()
      this.webContents.isLoadingMainFrame = () => false
      this.webContents.send = (channel, payload) => {
        this.sentMessages.push({ channel, payload })
        this.events.push(['send', payload?.tone || ''])
      }
      createdWindows.push(this)
    }
    setTitle(t) { this.title = t }
    setAlwaysOnTop() {}
    setFocusable() {}
    setIgnoreMouseEvents(ignore, opts) { this.ignoreMouseCalls.push([ignore, opts]) }
    setContentProtection(flag) {
      this.contentProtectionCalls.push(Boolean(flag))
      this.events.push(['contentProtection', Boolean(flag)])
    }
    loadURL() {}
    loadFile() {}
    setBounds(b) { this.bounds = b }
    showInactive() {
      this.visible = true
      this.events.push(['showInactive'])
    }
    hide() {
      this.visible = false
      this.events.push(['hide'])
    }
    isDestroyed() { return this.closed }
    close() { this.closed = true; this.visible = false; this.emit('closed') }
  }

  const fakeScreen = {
    screenToDipRect: (_win, rect) => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }),
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    getCursorScreenPoint: () => ({ x: 500, y: 500 })
  }

  const overlay = new MechanicFeedbackOverlayManager({
    BrowserWindowClass: TrackingBrowserWindow,
    screenApi: fakeScreen,
    resolveGameBounds: () => ({ left: 0, top: 0, right: 1920, bottom: 1080 }),
    platform: 'win32',
    setTimeoutFn: (fn, ms) => {
      const handle = { fn, ms, cleared: false, unref() {} }
      timers.push(handle)
      return handle
    },
    clearTimeoutFn: handle => { if (handle) handle.cleared = true },
    setIntervalFn: (fn, ms) => {
      const handle = { fn, ms, cleared: false, unref() {} }
      intervals.push(handle)
      return handle
    },
    clearIntervalFn: handle => { if (handle) handle.cleared = true }
  })

  // 1. prime() 创建窗口时一次性开启 setContentProtection(true) 且无动态切换方法
  const win = overlay.prime()
  assert.deepEqual(win.contentProtectionCalls, [true])
  assert.deepEqual(win.ignoreMouseCalls, [[true, { forward: false }]])
  assert.equal(typeof overlay.setCaptureProtected, 'undefined')
  assert.equal(typeof overlay.setCaptureActiveLock, 'undefined')
  // 窗口创建时即锚定在游戏显示器坐标上，避免双屏异构 DPI 搬迁抖动
  assert.ok(Number.isFinite(win.options.x) && Number.isFinite(win.options.y))
  overlay.markRendererReady(win.webContents)

  // 2. 联动 MapMechanicRollerManager：冷启动 starting -> roll -> started -> 外部轻提示 -> matched 绿框 -> 快速连洗 -> alert -> hide 全程零翻转
  const child = new EventEmitter()
  child.pid = 9901
  child.killed = false
  child.exitCode = null
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kill = () => { child.killed = true }
  const writtenTimeline = []
  child.stdin.on('data', chunk => {
    for (const line of String(chunk).split('\n').filter(Boolean)) {
      const cmd = JSON.parse(line)
      writtenTimeline.push({
        cmd: cmd.cmd,
        highlightsVisibleAtWrite: Boolean(overlay.snapshot?.highlightsVisible)
      })
    }
  })

  let triggerReady = null
  let resolveSpawned = null
  const spawnedPromise = new Promise(resolve => { resolveSpawned = resolve })
  const manager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    automationLock: new AutomationLock(),
    feedbackOverlay: overlay,
    resolveScriptPath: () => path.join(ROOT, 'src/assets/scripts/map_mechanic_roller.py'),
    spawnOperation: () => {
      triggerReady = () => child.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`)
      resolveSpawned?.()
      return child
    },
    stopProcess: async () => { child.killed = true; child.exitCode = 0; return true }
  })

  const cfg = { ...createDefaultMechanicRollerConfig('cn'), enabled: true }
  manager.syncRuntimeConfig({ enabled: true, config: cfg })
  const coldStartPromise = manager.start({ config: cfg })
  assert.equal(overlay.snapshot?.tone, 'starting')
  assert.deepEqual(win.contentProtectionCalls, [true], 'starting 阶段严禁动态翻转 setContentProtection')

  await spawnedPromise
  triggerReady()
  const firstStart = await coldStartPromise
  assert.equal(firstStart.success, true)
  assert.equal(writtenTimeline.length, 1)
  assert.equal(writtenTimeline[0].cmd, 'roll')
  assert.deepEqual(win.contentProtectionCalls, [true], '下发 roll 指令前严禁重复调用 setContentProtection')

  child.stdout.write(`EVENT ${JSON.stringify({ event: 'started', maxOperations: 100 })}\n`)
  assert.equal(overlay.snapshot?.tone, 'started')
  assert.deepEqual(win.contentProtectionCalls, [true])

  overlay.showGameNotice({
    tone: 'warning',
    badge: '任务繁忙',
    title: '无法执行一键回城',
    detail: '当前正在执行玩法洗词，请稍候或按 Alt+3 急停'
  })
  assert.deepEqual(win.contentProtectionCalls, [true])

  child.stdout.write(`EVENT ${JSON.stringify({
    event: 'stopped',
    stopCode: 'matched',
    reason: '已洗出目标词条',
    operations: 5,
    windowBounds: { left: 0, top: 0, right: 1920, bottom: 1080 },
    matchedScreenRegions: [
      { left: 760, top: 420, width: 220, height: 28, text: '神圣动物生成率提高 92%', keyword: '神圣动物生成率提高' }
    ],
    decision: { matchedGroupName: '高生成率单核' }
  })}\n`)
  assert.equal(overlay.snapshot?.tone, 'matched')
  assert.equal(overlay.snapshot?.highlightsVisible, true)
  assert.deepEqual(win.contentProtectionCalls, [true], 'matched 命中绿框展示期间严禁动态关闭 setContentProtection')

  // 快速连洗：在上一轮 matched 绿框尚未消失时立刻再次 start()，下发新一轮 roll 前必须清空绿框
  const secondStart = await manager.start({ config: cfg })
  assert.equal(secondStart.success, true)
  assert.equal(writtenTimeline.length, 2)
  assert.equal(writtenTimeline[1].cmd, 'roll')
  assert.equal(writtenTimeline[1].highlightsVisibleAtWrite, false, '快速连洗下发新一轮 roll 前必须清空上一轮命中绿框')
  assert.deepEqual(win.contentProtectionCalls, [true])

  child.stdout.write(`EVENT ${JSON.stringify({
    event: 'stopped',
    stopCode: 'missing_currency',
    reason: '缺少混沌石',
    operations: 2
  })}\n`)
  assert.equal(overlay.snapshot?.tone, 'alert')
  assert.deepEqual(win.contentProtectionCalls, [true])

  overlay.hide()
  assert.deepEqual(win.contentProtectionCalls, [true], '全生命周期仅在窗口创建时调用一次 setContentProtection(true)，绝不动态翻转')
  assert.deepEqual(win.ignoreMouseCalls, [[true, { forward: false }]], '全程保持 setIgnoreMouseEvents(true, { forward: false }) 不变')

  await manager.cleanup()
})

test('命中浮窗置顶重申、hide 渲染层重置、崩溃自愈、showGameNotice 与 4K DPI 降级坐标换算', () => {
  const createdWindows = []
  const timers = []
  const intervals = []

  class InspectableBrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.title = options.title || ''
      this.bounds = { x: 0, y: 0, width: options.width, height: options.height }
      this.closed = false
      this.visible = false
      this.events = []
      this.alwaysOnTopCalls = []
      this.moveTopCalls = 0
      this.ignoreMouseCalls = []
      this.contentProtectionCalls = []
      this.sentMessages = []
      this.webContents = new EventEmitter()
      this.webContents.destroyed = false
      this.webContents.crashed = false
      this.webContents.isDestroyed = () => this.webContents.destroyed
      this.webContents.isCrashed = () => this.webContents.crashed
      this.webContents.isLoadingMainFrame = () => false
      this.webContents.send = (channel, payload) => {
        this.sentMessages.push({ channel, payload })
        this.events.push(['send', payload?.visible === false ? 'hide-reset' : (payload?.tone || '')])
      }
      createdWindows.push(this)
    }
    setTitle(t) { this.title = t }
    setAlwaysOnTop(flag, level) {
      this.alwaysOnTopCalls.push([flag, level])
      this.events.push(['alwaysOnTop', flag, level])
    }
    moveTop() {
      this.moveTopCalls += 1
      this.events.push(['moveTop'])
    }
    setFocusable() {}
    setIgnoreMouseEvents(ignore, opts) { this.ignoreMouseCalls.push([ignore, opts]) }
    setContentProtection(flag) {
      this.contentProtectionCalls.push(Boolean(flag))
      this.events.push(['contentProtection', Boolean(flag)])
    }
    loadURL() {}
    loadFile() {}
    setBounds(b) {
      this.bounds = b
      this.events.push(['setBounds', b])
    }
    showInactive() {
      this.visible = true
      this.events.push(['showInactive'])
    }
    hide() {
      this.visible = false
      this.events.push(['hide'])
    }
    isDestroyed() { return this.closed }
    destroy() { this.closed = true; this.visible = false; this.emit('closed') }
    close() { this.closed = true; this.visible = false; this.emit('closed') }
  }

  // 1. 4K (3840x2160 @ 175% DPI)：即使 screenToDipRect 异常，也必须按 scaleFactor=1.75 正确换算而非飞出屏幕
  const screenWithBrokenDipApi = {
    screenToDipRect: () => { throw new Error('screenToDipRect unavailable') },
    getPrimaryDisplay: () => ({
      scaleFactor: 1.75,
      bounds: { x: 0, y: 0, width: 2194, height: 1234 },
      workArea: { x: 0, y: 0, width: 2194, height: 1186 }
    }),
    getAllDisplays: () => ([{
      scaleFactor: 1.75,
      bounds: { x: 0, y: 0, width: 2194, height: 1234 },
      workArea: { x: 0, y: 0, width: 2194, height: 1186 }
    }]),
    getCursorScreenPoint: () => ({ x: 900, y: 500 })
  }

  const gameBounds4K = { left: 0, top: 0, right: 3840, bottom: 2160 }
  const matchedRegions4K = [
    { left: 1575, top: 875, width: 525, height: 42, text: '神圣动物生成率提高 92%', keyword: '神圣动物生成率提高' }
  ]
  const dipBoxes = convertMatchedScreenRegionsToDip(matchedRegions4K, screenWithBrokenDipApi, 'win32')
  assert.equal(dipBoxes.length, 1)
  assert.equal(dipBoxes[0].x, Math.round(1575 / 1.75) - 8)
  assert.equal(dipBoxes[0].y, Math.round(875 / 1.75) - 4)
  assert.ok(dipBoxes[0].x < 2194 && dipBoxes[0].y < 1234, '4K 物理坐标降级换算后必须落在 DIP 可视屏幕内')

  const layout4K = computeMechanicOverlayLayout(gameBounds4K, matchedRegions4K, screenWithBrokenDipApi, 'win32')
  assert.ok(layout4K.bounds.x >= 0 && layout4K.bounds.x + layout4K.bounds.width <= 2195, `4K 浮窗 X 越界: ${JSON.stringify(layout4K.bounds)}`)
  assert.ok(layout4K.bounds.y >= 0 && layout4K.bounds.y + layout4K.bounds.height <= 1235, `4K 浮窗 Y 越界: ${JSON.stringify(layout4K.bounds)}`)
  assert.equal(layout4K.bannerBounds.x, Math.round((2194 - 540) / 2))

  // 2. publishCurrent / showGameNotice 每次展示前必须重申 screen-saver 置顶并在 showInactive 后 moveTop()
  const overlay = new MechanicFeedbackOverlayManager({
    BrowserWindowClass: InspectableBrowserWindow,
    screenApi: screenWithBrokenDipApi,
    resolveGameBounds: () => gameBounds4K,
    platform: 'win32',
    setTimeoutFn: (fn, ms) => {
      const h = { fn, ms, cleared: false, unref() {} }
      timers.push(h)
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

  const win1 = overlay.prime()
  overlay.markRendererReady(win1.webContents)

  // started -> hide（发送 { visible: false } 重置渲染层，清除隐藏态动画/is-fading）-> matched
  overlay.showForStatus({ event: 'started', windowBounds: gameBounds4K })
  overlay.hide()
  assert.deepEqual(win1.sentMessages.at(-1).payload, { visible: false }, 'hide() 前应重置渲染层状态避免隐藏态动画与 is-fading 残留')

  const idxBeforeMatch = win1.events.length
  overlay.showForStatus({
    event: 'stopped',
    lastStopCode: 'matched',
    lastStopReason: '已命中目标词条',
    operations: 4,
    windowBounds: gameBounds4K,
    matchedScreenRegions: matchedRegions4K
  })
  const matchEvents = win1.events.slice(idxBeforeMatch)
  const protectCallsInMatch = matchEvents.filter(e => e[0] === 'contentProtection')
  const topmostIdx = matchEvents.findIndex(e => e[0] === 'alwaysOnTop' && e[1] === true && e[2] === 'screen-saver')
  const showIdx = matchEvents.findIndex(e => e[0] === 'showInactive')
  const moveTopIdx = matchEvents.findIndex(e => e[0] === 'moveTop')
  assert.deepEqual(protectCallsInMatch, [], 'matched 展示期间严禁动态切换 setContentProtection')
  assert.deepEqual(win1.contentProtectionCalls, [true], '浮窗全生命周期仅在创建时一次性开启 setContentProtection(true)')
  assert.ok(topmostIdx >= 0 && topmostIdx < showIdx, 'matched 须在 showInactive 前重申 screen-saver 置顶')
  assert.ok(moveTopIdx > showIdx, 'matched 须在 showInactive 后调用 moveTop 提至 Z 序顶端')

  // 横幅到期缩窗保留高亮框时也重申置顶与 moveTop
  const topCountBeforeShrink = win1.alwaysOnTopCalls.length
  const moveCountBeforeShrink = win1.moveTopCalls
  timers.find(t => !t.cleared && t.ms === 4500).fn()
  assert.equal(win1.visible, true, '命中高亮框仍在显示时，横幅到期不得隐藏窗口')
  assert.ok(win1.alwaysOnTopCalls.length > topCountBeforeShrink, '缩窗保留高亮框后须重申 screen-saver 置顶')
  assert.ok(win1.moveTopCalls > moveCountBeforeShrink, '缩窗保留高亮框后须调用 moveTop')

  // showGameNotice 同样重申置顶
  const idxBeforeNotice = win1.events.length
  overlay.showGameNotice({ tone: 'warning', badge: '提示', title: '测试提示', detail: '内容' })
  const noticeEvents = win1.events.slice(idxBeforeNotice)
  assert.ok(noticeEvents.some(e => e[0] === 'alwaysOnTop' && e[1] === true && e[2] === 'screen-saver'))
  assert.ok(noticeEvents.some(e => e[0] === 'moveTop'))

  // 3. 渲染进程崩溃（render-process-gone）后自动销毁坏窗并在下次展示时重建恢复
  win1.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
  assert.equal(win1.closed, true)
  assert.equal(overlay.window, null)

  overlay.showForStatus({
    event: 'stopped',
    lastStopCode: 'matched',
    lastStopReason: '崩溃后恢复命中展示',
    operations: 2,
    windowBounds: gameBounds4K
  })
  assert.equal(createdWindows.length, 2, '崩溃后再次展示应自动重建浮窗')
  const win2 = createdWindows[1]
  overlay.markRendererReady(win2.webContents)
  assert.equal(win2.visible, true)
  assert.equal(win2.sentMessages.at(-1).payload.tone, 'matched')

  // 4. Vue 浮窗源码确认 banner 节点具备 :key="overlayState.id"，防止复用上一轮淡出态 DOM
  const viewSource = readRepo('src/domains/combat/MechanicFeedbackOverlayView.vue')
  assert.match(viewSource, /<main[\s\S]*?:key="overlayState\.id"[\s\S]*?class="mechanic-feedback-banner"/)

  overlay.close()
})

test('MapMechanicRollerManager 注入 BLAS/OMP 单线程、消除 prewarm/connected 竞态、意外退出自动补预热与 0ms 热路径', async () => {
  class MockWorker extends EventEmitter {
    constructor({ elevated = false, env = {} } = {}) {
      super()
      this.pid = Math.floor(20000 + Math.random() * 10000)
      this.killed = false
      this.exitCode = null
      this.isRemoteElevated = elevated
      this.env = env
      this.commands = []
      this.stdout = new PassThrough()
      this.stderr = new PassThrough()
      this.stdin = {
        destroyed: false,
        write: line => {
          const msg = JSON.parse(String(line).trim())
          this.commands.push(msg)
          if (msg.cmd === 'roll') {
            queueMicrotask(() => {
              this.stdout.write(`EVENT ${JSON.stringify({ event: 'started', maxOperations: 100, windowBounds: { left: 0, top: 0, right: 3840, bottom: 2160 } })}\n`)
            })
          } else if (msg.cmd === 'shutdown') {
            queueMicrotask(() => {
              this.exitCode = 0
              this.emit('close', 0)
            })
          }
          return true
        }
      }
      queueMicrotask(() => {
        this.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`)
      })
    }
    crash() {
      this.exitCode = 1
      this.emit('close', 1)
    }
    kill() {
      this.killed = true
      this.exitCode = 0
      this.emit('close', 0)
    }
  }

  // 1. prewarm() 在 await shouldUseElevatedHost 期间 broker 连上 -> 直接拉起高权限 Worker（不降级只读），且注入 OPENBLAS/OMP=1
  const broker = new EventEmitter()
  let hostConnected = false
  let probeCalls = 0
  broker.hasActiveConnection = () => hostConnected
  broker.shouldUseElevatedHost = async () => { probeCalls += 1; return true }
  broker.executeMechanicStep = async () => ({ state: 'parked', dispatchedPress: true })
  broker.cancelMechanicStep = async () => ({ success: true, inputReleased: true, hadActiveStep: false })

  const spawnedWorkers = []
  let resolvePythonCount = 0
  const cfg = createDefaultMechanicRollerConfig('cn')
  cfg.enabled = true

  const mgr = new MapMechanicRollerManager({
    python: {
      resolvePythonRuntimeAsync: async () => {
        resolvePythonCount += 1
        return { ready: true, path: 'fake-python.exe' }
      }
    },
    platform: 'win32',
    elevatedAutomation: () => broker,
    resolveScriptPath: () => 'fake_script.py',
    autoRewarmDelayMs: 25,
    fallbackSpawn: (_py, _args, opts) => {
      const w = new MockWorker({ elevated: false, env: opts?.env })
      spawnedWorkers.push({ opts, worker: w })
      return w
    }
  })

  mgr.syncRuntimeConfig({ enabled: true, config: cfg, preset: cfg.presets[0], emergencyStopShortcut: 'Alt+3' })

  const prewarmRes = await mgr.prewarm({ primeOverlay: false, prewarmWorker: true })
  assert.equal(prewarmRes.success, true)
  assert.equal(probeCalls, 0, '模型预热完全退出权限探测')
  assert.equal(spawnedWorkers.length, 1)
  assert.equal(spawnedWorkers[0].opts.env.OPENBLAS_NUM_THREADS, '1')
  assert.equal(spawnedWorkers[0].opts.env.OMP_NUM_THREADS, '1')

  // 提权宿主稍后建连（触发 connected 事件）：绝不重拉或替换已常驻 OCR Worker！
  hostConnected = true
  broker.emit('connected')
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(spawnedWorkers.length, 1, 'broker.connected 绝不能触发 OCR Worker 重建')
  assert.equal(mgr.getStatus().visionInitCount, 1)

  // 2. 热启动 0ms 快速路径：已就绪视觉 Worker 触发热键时，不重复调用 resolvePythonRuntimeAsync 且毫秒级下发 roll
  const resolveBeforeHotStart = resolvePythonCount
  const t0 = performance.now()
  const hotTrig = mgr.toggleFromHotkey({ shortcutBackend: 'elevated-host' })
  assert.equal(hotTrig.handled, true)
  assert.equal(hotTrig.action, 'start')
  const hotRes = await hotTrig.promise
  const hotElapsedMs = performance.now() - t0
  assert.equal(hotRes.success, true)
  assert.equal(hotRes.inputMode, 'elevated_host')
  assert.equal(resolvePythonCount, resolveBeforeHotStart, '热路径不应重复探测 Python 运行时')
  assert.equal(spawnedWorkers.length, 1, '热路径必须直接复用单一本地视觉 Worker')
  assert.ok(hotElapsedMs < 50, `热路径启动耗时应 < 50ms，实测 ${hotElapsedMs.toFixed(1)}ms`)

  // 3. 运行期间停机后不因历史 connected 触发重拉
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(mgr.status, 'running')
  spawnedWorkers[0].worker.stdout.write(`EVENT ${JSON.stringify({ event: 'stopped', stopCode: 'matched', reason: '命中', operations: 1 })}\n`)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(mgr.status, 'idle')

  // 4. 启用态下常驻 Worker 意外退出（例如外部强杀）-> 后台自动补预热新 Worker
  spawnedWorkers[0].worker.crash()
  assert.equal(mgr.getStatus().workerReady, false)
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(spawnedWorkers.length, 2, '启用态下常驻 Worker 意外退出后应自动后台补预热')
  assert.equal(mgr.getStatus().workerReady, true)

  // 5. shutdown() 关闭功能后绝不再自动补预热
  await mgr.shutdown()
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(spawnedWorkers.length, 2, 'shutdown 关闭功能后不得自动重启 Worker')

  // 6. 第二批解耦：broker.on('connected') 绝不再触发拉起 OCR Worker（OCR 预热完全由启用开关 prewarm 驱动）
  mgr.syncRuntimeConfig({ enabled: true, config: cfg, preset: cfg.presets[0], emergencyStopShortcut: 'Alt+3' })
  broker.emit('connected')
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(spawnedWorkers.length, 2, 'broker connected 绝不应拉起或重启 OCR Worker')

  await mgr.cleanup()
})

test('Python 侧 4K 首帧光标锚点 ROI 截取+全图无缝回退、持久 grabber 复用与 0ms 修饰键释放检查', () => {
  const pythonSpeedCheck = `
import io, json, sys, threading, time
from unittest.mock import patch
import numpy as np

sys.path.insert(0, r"${path.join(ROOT, 'src/assets/scripts')}")
import map_mechanic_roller as mmr

# 1. 4K 光标锚点初始 ROI 尺寸验证（面积约为全屏 20%~30%，4 像素对齐）
roi_4k = mmr._compute_initial_anchor_roi((1920, 1080), 3840, 2160)
assert roi_4k is not None, roi_4k
ox, oy, rw, rh = roi_4k
assert ox % 4 == 0 and oy % 4 == 0 and rw % 4 == 0 and rh % 4 == 0, roi_4k
area_ratio = (rw * rh) / float(3840 * 2160)
assert 0.15 <= area_ratio <= 0.40, f"unexpected 4K initial ROI area ratio: {area_ratio:.3f}"
assert mmr._compute_initial_anchor_roi((-10, 500), 3840, 2160) is None

# 2. run_roll 首帧优先截取光标锚点 ROI；当 ROI 内无卡时无缝回退全窗口定位并成功命中
capture_rects = []
full_4k = np.zeros((2160, 3840, 3), dtype=np.uint8)
def fake_capture(rect, grabber=None):
    capture_rects.append(dict(rect))
    return np.zeros((int(rect["height"]), int(rect["width"]), 3), dtype=np.uint8)

analyze_calls = []
def fake_analyze(frame, **kwargs):
    analyze_calls.append({"shape": frame.shape[:2], "roi_offset": kwargs.get("roi_offset"), "full_frame_size": kwargs.get("full_frame_size")})
    if kwargs.get("full_frame_size") is not None:
        return {"found": False, "metrics": {"locateMs": 8.0}}
    return {
        "found": True,
        "rarity": "rare",
        "unidentified": False,
        "corrupted": False,
        "affixLines": ["神圣动物生成率提高 92%"],
        "affixLineItems": [{"text": "神圣动物生成率提高 92%", "region": {"x": 1500, "y": 800, "width": 320, "height": 30}}],
        "currencies": [{"key": "chaos", "name": "混沌石", "confidence": 0.96, "center": {"x": 1600, "y": 950}, "region": {"x": 1580, "y": 930, "width": 40, "height": 40}}],
        "currencyKeys": ["chaos"],
        "cardRegion": {"x": 1460, "y": 720, "width": 420, "height": 180},
        "bodyRegion": {"x": 1470, "y": 770, "width": 400, "height": 120},
        "trayRegion": {"x": 1470, "y": 900, "width": 400, "height": 80},
        "metrics": {"locateMs": 22.0},
    }

win_4k = {"left": 0, "top": 0, "right": 3840, "bottom": 2160}
preset = {
    "strategy": "chaos",
    "targetGroups": [{"id": "g1", "name": "高生成率", "enabled": True, "matchMode": "all", "rules": [{"enabled": True, "keyword": "神圣动物生成率提高 #%", "operator": ">=", "value": 80}]}],
    "blacklist": [],
}
with patch.object(mmr, "analyze_mechanic_frame", side_effect=fake_analyze):
    sess = mmr.MapMechanicRollerSession(
        {"preset": preset, "triggerSource": "hotkey", "playSoundOnStop": False},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda *_a, **_kw: None,
        foreground_reader=lambda: (True, "Path of Exile", "fg", "PathOfExile.exe", win_4k),
        poe2_checker=lambda: (False, ""),
        cursor_getter=lambda: (1920, 1080),
        frame_capturer=fake_capture,
        modifier_state_reader=lambda: False,
    )
    res = sess.run_roll()

assert res["stopCode"] == "matched", res
assert len(capture_rects) == 1, capture_rects
assert capture_rects[0]["width"] == 3840 and capture_rects[0]["height"] == 2160, f"普通热键启动应无鼠标全客户区直达定位: {capture_rects[0]}"

# 3. 修饰键释放检查：未按下时 0ms 瞬间放行，按下时毫秒级等待松开
t0 = time.perf_counter()
ok0, _, _ = sess._wait_modifiers_released(0.15)
assert ok0 is True and (time.perf_counter() - t0) < 0.02

mod_polls = {"n": 0}
def releasing_mod():
    mod_polls["n"] += 1
    return mod_polls["n"] < 3

sess_mod = mmr.MapMechanicRollerSession(
    {"preset": preset, "playSoundOnStop": False},
    stop_event=threading.Event(),
    modifier_state_reader=releasing_mod,
)
t1 = time.perf_counter()
ok1, _, _ = sess_mod._wait_modifiers_released(0.15)
elapsed1 = time.perf_counter() - t1
assert ok1 is True and mod_polls["n"] == 3 and elapsed1 < 0.10, (ok1, mod_polls, elapsed1)

# 4. run_worker_loop 创建并复用持久 grabber，退出时安全 close()
class DummyGrabber:
    def __init__(self):
        self.closed = False
    def close(self):
        self.closed = True

dummy_grabber = DummyGrabber()
seen_grabbers = []
class CaptureGrabberSession:
    def __init__(self, config, stop_event=None, engine=None):
        self.grabber = None
    def run_roll(self):
        seen_grabbers.append(self.grabber)
        mmr.emit("stopped", stopCode="matched", reason="ok", operations=0)
        return {"success": True}

stdin_data = "\\n".join([
    json.dumps({"cmd": "roll", "requestId": "r1", "config": {}}),
    json.dumps({"cmd": "shutdown"}),
]) + "\\n"

with patch.object(mmr, "get_ocr_engine", return_value=object()), \
     patch.object(mmr, "warmup_ocr_engine", return_value=None), \
     patch.object(mmr, "load_currency_templates", return_value=[]), \
     patch.object(mmr, "create_screen_capturer", return_value=dummy_grabber), \
     patch.object(mmr, "MapMechanicRollerSession", CaptureGrabberSession), \
     patch.object(mmr, "emit", lambda *_a, **_kw: None), \
     patch.object(sys, "stdin", io.StringIO(stdin_data)):
    rc = mmr.run_worker_loop()

assert rc == 0, rc
assert len(seen_grabbers) == 1 and seen_grabbers[0] is dummy_grabber, seen_grabbers
assert dummy_grabber.closed is True, "worker 退出时必须关闭持久 grabber 归还 GDI 句柄"

print("PY_SPEED_AND_ROI_OK")
`
  const output = execFileSync(PYTHON_EXE, ['-c', pythonSpeedCheck], { encoding: 'utf8', timeout: 20000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_SPEED_AND_ROI_OK')
})

test('MapMechanicRollerManager 单一本地常驻 Worker 与 Host 输入解耦，绝不经 combat.mechanic-roll 拉起高权 OCR 进程', async () => {
  const spawnCalls = []
  const manager = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    platform: 'win32',
    elevatedAutomation: () => ({
      currentElevatedCache: false,
      hasActiveConnection: () => true,
      shouldUseElevatedHost: async () => true,
      executeMechanicStep: async () => ({ state: 'parked', dispatchedPress: true }),
      cancelMechanicStep: async () => ({ success: true, inputReleased: true, hadActiveStep: false }),
      on: () => {},
      off: () => {},
      removeListener: () => {}
    }),
    resolveScriptPath: () => '/mock/map_mechanic_roller.py',
    spawnWorker: options => {
      spawnCalls.push(options)
      const child = new EventEmitter()
      child.pid = 42420
      child.killed = false
      child.exitCode = null
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.stdin = new PassThrough()
      child.kill = () => {
        child.killed = true
        child.exitCode = 0
        child.emit('close', 0)
        return true
      }
      setImmediate(() => {
        child.stdout.write('EVENT {"event":"ready","processElevated":false}\n')
      })
      return child
    }
  })

  manager.syncRuntimeConfig({ enabled: true, config: { ...createDefaultMechanicRollerConfig('cn'), enabled: true } })
  await manager.ensureWorker()
  assert.equal(spawnCalls.length, 1)
  assert.equal(spawnCalls[0].operationId, undefined, '不再作为高权 operationId 启动')
  assert.equal(spawnCalls[0].stdin, 'pipe')
  assert.equal(spawnCalls[0].resident, true)
  assert.equal(manager.getStatus().visionProcessPrivilege, 'standard')
  await manager.cleanup()
})

test('消除命中浮窗偶发慢尾：页内导航不误清 rendererReady、did-finish-load 兜底就绪、先推快照再显窗与提前 prime 热备', async () => {
  const createdWindows = []
  const scheduled = []
  let nextTimerId = 1
  const fakeSetTimeout = (fn, ms) => {
    const id = nextTimerId++
    scheduled.push({ id, fn, ms, cleared: false })
    return id
  }
  const fakeClearTimeout = id => {
    const entry = scheduled.find(item => item.id === id)
    if (entry) entry.cleared = true
  }

  class FakeOverlayWindow {
    constructor(opts) {
      this.opts = opts
      this.destroyed = false
      this.visible = false
      this.events = []
      this.handlers = new Map()
      const wcHandlers = new Map()
      this.webContents = {
        isDestroyed: () => this.destroyed,
        isCrashed: () => false,
        isLoadingMainFrame: () => false,
        on: (name, fn) => {
          const list = wcHandlers.get(name) || []
          list.push(fn)
          wcHandlers.set(name, list)
        },
        emit: (name, ...args) => {
          for (const fn of wcHandlers.get(name) || []) fn(...args)
        },
        send: (channel, payload) => {
          this.events.push({ type: 'send', channel, tone: payload?.tone, visible: payload?.visible })
        }
      }
      createdWindows.push(this)
    }
    isDestroyed() { return this.destroyed }
    setTitle() {}
    setAlwaysOnTop() { this.events.push({ type: 'topmost' }) }
    setFocusable() {}
    setIgnoreMouseEvents() {}
    setContentProtection(val) { this.events.push({ type: 'protect', val }) }
    loadURL() { return Promise.resolve() }
    loadFile() { return Promise.resolve() }
    setBounds(b) { this.events.push({ type: 'bounds', b }) }
    showInactive() {
      this.visible = true
      this.events.push({ type: 'showInactive' })
    }
    moveTop() { this.events.push({ type: 'moveTop' }) }
    hide() { this.visible = false }
    close() { this.destroyed = true }
    on(name, fn) {
      const list = this.handlers.get(name) || []
      list.push(fn)
      this.handlers.set(name, list)
    }
  }

  const screenApi = {
    getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 2195, height: 1235 }, scaleFactor: 1.75 }),
    screenToDipRect: (_w, rect) => ({
      x: Math.round(rect.x / 1.75),
      y: Math.round(rect.y / 1.75),
      width: Math.max(1, Math.round(rect.width / 1.75)),
      height: Math.max(1, Math.round(rect.height / 1.75))
    }),
    getCursorScreenPoint: () => ({ x: 100, y: 100 })
  }

  const overlay = new MechanicFeedbackOverlayManager({
    BrowserWindowClass: FakeOverlayWindow,
    screenApi,
    setTimeoutFn: fakeSetTimeout,
    clearTimeoutFn: fakeClearTimeout
  })

  // 1. prime() 必须关闭 backgroundThrottling 并容忍页内导航（isInPlace=true）绝不误清 rendererReady
  const win = overlay.prime()
  assert.equal(win.opts.webPreferences.backgroundThrottling, false)
  overlay.markRendererReady(win.webContents)
  assert.equal(overlay.rendererReady, true)
  win.webContents.emit('did-start-navigation', {}, 'file:///dist/index.html#/mechanic-feedback-overlay', true, true)
  assert.equal(overlay.rendererReady, true, 'Vue Router 同页导航绝不可误清空 rendererReady')
  win.webContents.emit('did-start-navigation', {}, 'file:///dist/index.html#/other', false, false)
  assert.equal(overlay.rendererReady, true, '子框架导航绝不可误清空 rendererReady')

  // 2. publishCurrent() 必须先 send 再 showInactive，让 Vue DOM 更新与 Win32 置顶并行推进
  win.events.length = 0
  const frames = []
  const matchId = overlay.showForStatus({
    event: 'stopped',
    lastStopCode: 'matched',
    lastStopReason: '已洗出目标词条',
    operations: 5,
    windowBounds: { left: 0, top: 0, right: 3840, bottom: 2160 },
    matchedScreenRegions: [{ left: 1400, top: 900, width: 400, height: 40, text: 'test', keyword: 'test' }]
  }, { onFrame: timing => frames.push(timing) })
  const sendIdx = win.events.findIndex(e => e.type === 'send' && e.tone === 'matched')
  const showIdx = win.events.findIndex(e => e.type === 'showInactive')
  assert.ok(sendIdx >= 0 && showIdx > sendIdx, `应先发送渲染快照再 showInactive: ${JSON.stringify(win.events)}`)
  win.isVisible = () => win.visible
  const applied = Date.now()
  assert.equal(overlay.markFrame({}, matchId, applied, applied), false)
  assert.equal(overlay.markFrame(win.webContents, matchId - 1, applied, applied), false)
  assert.equal(frames.length, 0)
  assert.equal(overlay.markFrame(win.webContents, matchId, applied, applied + 16), true)
  assert.equal(overlay.markFrame(win.webContents, matchId, applied, applied + 32), false)
  assert.equal(frames[0].renderMs, 16)
  assert.equal(frames[0].readyAtRequest, true)

  // 3. 非同页整页重载触发 did-start-navigation(isInPlace=false, isMainFrame=true) 才重置，重新握手后立刻恢复投递
  win.webContents.emit('did-start-navigation', {}, 'file:///dist/index.html#/mechanic-feedback-overlay', false, true)
  assert.equal(overlay.rendererReady, false)
  overlay.markRendererReady(win.webContents)
  assert.equal(overlay.rendererReady, true, '整页重载完成重新握手后应立刻恢复 rendererReady')

  // 4. MapMechanicRollerManager 在 syncRuntimeConfig(enabled=true) 时第一时间 prime 浮窗
  let primeCount = 0
  const fakeOverlay = { prime: () => { primeCount += 1 }, showForStatus: () => {}, clearHighlights: () => {} }
  const mgr = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    feedbackOverlay: fakeOverlay,
    elevatedAutomation: null
  })
  mgr.syncRuntimeConfig({ enabled: true, config: { enabled: true } })
  assert.equal(primeCount, 1, '开启玩法洗词同步运行时配置时必须立即预热浮窗')
  overlay.close()
  await mgr.cleanup()
})

test('Python 侧消除命中慢尾与第 2+ 下点歪误开：命中免全图回退、先发 stopped 再响铃、2→6 行 ROI 不裁切与跨帧防点歪拦截', () => {
  const pySuite = `
import sys, time, threading
from unittest.mock import patch
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts').replace(/\\/g, '\\\\')}')
import map_mechanic_vision as v
import map_mechanic_roller as mmr

W, H = 3840, 2160
templates = {k: art for k, _n, art in v.load_currency_templates()}

def build_4k_card(affix_specs, currencies=("chaos", "scouring"), *, fixed_bottom_y=None):
    img = np.full((H, W, 3), (38, 42, 48), dtype=np.uint8)
    cx = 1280
    cw, hdr_h = 560, 108
    total_h = hdr_h + 98 + len(affix_specs) * 44 + 12
    if fixed_bottom_y is not None:
        by2 = int(fixed_bottom_y)
        cy = by2 - total_h
    else:
        cy = 680
        by2 = cy + total_h
    by1 = cy + hdr_h
    guard_y = by1 + 22
    div_y_draw = by1 + 74
    line_ys = [by1 + 98 + i * 44 for i in range(len(affix_specs))]
    cv2.rectangle(img, (cx, cy), (cx + cw, by1), (24, 30, 36), -1)
    cv2.rectangle(img, (cx, cy), (cx + cw, by1), (72, 162, 210), 4)
    cv2.rectangle(img, (cx + 8, cy + 8), (cx + 68, by1 - 8), (66, 152, 198), -1)
    cv2.rectangle(img, (cx + cw - 68, cy + 8), (cx + cw - 8, by1 - 8), (66, 152, 198), -1)
    cv2.rectangle(img, (cx, by1), (cx + cw, by2), (10, 10, 10), -1)
    cv2.rectangle(img, (cx + 84, div_y_draw), (cx + cw - 84, div_y_draw + 4), (72, 128, 168), -1)
    cv2.rectangle(img, (cx, by2), (cx + cw, by2 + 4), (76, 128, 158), -1)
    pil_img = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(pil_img)
    font_title = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 34)
    font_body = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 30)
    draw.text((cx + 190, cy + 12), '多节 植株', font=font_title, fill=(255, 255, 119))
    draw.text((cx + 200, cy + 56), '野性根须', font=font_title, fill=(255, 255, 119))
    draw.text((cx + 160, guard_y), '由神圣动物守卫', font=font_body, fill=(196, 196, 196))
    for idx, (txt, rgb, lx) in enumerate(affix_specs):
        draw.text((lx, line_ys[idx]), txt, font=font_body, fill=rgb)
    img = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)
    icon_h = 74
    ty = by2 + 18
    start_x = cx + (cw - len(currencies) * 100) // 2
    icon_centers = {}
    for idx, key in enumerate(currencies):
        art = templates[key]
        iw = int(round(icon_h * art.shape[1] / art.shape[0]))
        scaled = cv2.resize(art, (iw, icon_h), interpolation=cv2.INTER_AREA)
        ix = start_x + idx * 100
        cv2.rectangle(img, (ix - 10, ty - 10), (ix + iw + 10, ty + icon_h + 10), (16, 16, 18), -1)
        alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
        roi_icon = img[ty:ty+icon_h, ix:ix+iw].astype(np.float32)
        img[ty:ty+icon_h, ix:ix+iw] = np.uint8(scaled[:, :, :3] * alpha + roi_icon * (1.0 - alpha))
        icon_centers[key] = (ix + iw // 2, ty + icon_h // 2)
    return img, {"x": cx, "y": cy, "width": cw, "height": by2 - cy}, icon_centers

# 1. 真实物理模型：底边与通货固定不动，2 行短卡洗成 6 行长卡（顶部大幅上移）时追踪 ROI 顶部与底部均零裁切
img2, cr2, centers2 = build_4k_card([
    ("神圣动物生成率提高 20%", (136, 136, 255), 1356),
    ("物品数量提高 12%", (136, 136, 255), 1420),
])
img2_anchored, cr2_anchored, centers2_anchored = build_4k_card([
    ("神圣动物生成率提高 20%", (136, 136, 255), 1356),
    ("物品数量提高 12%", (136, 136, 255), 1420),
], fixed_bottom_y=1162)
img6, cr6, centers6 = build_4k_card([
    ("神圣动物生成率提高 102%", (136, 136, 255), 1356),
    ("额外生成 6 只稀有 3 阶神圣动物", (136, 136, 255), 1306),
    ("神圣动物为稀有的几率提高 87%", (136, 136, 255), 1312),
    ("物品数量提高 48%", (136, 136, 255), 1420),
    ("额外包含 5 个通货物品", (136, 136, 255), 1390),
    ("3 阶神圣动物掉落一个额外丝线", (178, 141, 76), 1314),
], fixed_bottom_y=1162)
assert cr2_anchored["y"] + cr2_anchored["height"] == cr6["y"] + cr6["height"] == 1162
assert centers2_anchored["chaos"] == centers6["chaos"], "底边固定时通货坐标恒定不变"
ox, oy, rw, rh = mmr._compute_tracking_roi(cr2_anchored, W, H)
assert oy <= cr6["y"] - 80, f"2行短卡洗成6行长卡向上长高时追踪 ROI 顶部必须留足伸展空间无裁切: {(oy, cr6)}"
assert oy + rh >= cr6["y"] + cr6["height"] + 220, f"追踪 ROI 底部必须稳稳包住固定通货栏: {(oy + rh, cr6)}"

# 2. _validate_currency_click_target 严厉拦截所有误开地图玩法的危险坐标
card_b = cr6["y"] + cr6["height"]
card_cx = cr6["x"] + cr6["width"] / 2.0
valid_ok, r_ok = mmr._validate_currency_click_target(
    {"center": {"x": centers6["chaos"][0], "y": centers6["chaos"][1]}, "region": {"x": centers6["chaos"][0]-37, "y": card_b+18, "width": 74, "height": 74}, "iconSize": 74, "confidence": 0.94},
    cr6, win_w=W, win_h=H, currency_key="chaos", tray_count=2, locked_icon_size=74, locked_card_cx=card_cx
)
assert valid_ok and r_ok == "ok", (valid_ok, r_ok)

# 2a. 落入卡片正文（直接触发开启玩法！）必须拦截
bad_in_body, r_body = mmr._validate_currency_click_target(
    {"center": {"x": int(card_cx), "y": card_b - 40}, "iconSize": 74},
    cr6, win_w=W, win_h=H
)
assert not bad_in_body and r_body == "click_inside_card_body", (bad_in_body, r_body)

# 2b. 掉到卡片下方 3D 玩法实体（超过合法托盘带）必须拦截
bad_below, r_below = mmr._validate_currency_click_target(
    {"center": {"x": int(card_cx), "y": card_b + 320}, "iconSize": 74},
    cr6, win_w=W, win_h=H
)
assert not bad_below and r_below == "click_below_tray_band", (bad_below, r_below)

# 2c. 跨帧同通货横向异常漂移必须拦截
bad_dx, r_dx = mmr._validate_currency_click_target(
    {"center": {"x": centers6["chaos"][0] + 180, "y": centers6["chaos"][1]}, "iconSize": 74},
    cr6, win_w=W, win_h=H, currency_key="chaos", tray_count=2, locked_icon_size=74, locked_card_cx=card_cx,
    locked_currency_dx={("chaos", 2): centers6["chaos"][0] - card_cx}
)
assert not bad_dx and r_dx == "currency_dx_jump", (bad_dx, r_dx)

# 3. verify_currency_icon_at 精确区分原位通货 vs 卡片骤缩移位后的空白地面（杜绝 OCR 期间卡片变形误开玩法）
half = 78
cx6, cy6 = centers6["chaos"]
ok_same, sc_same, _ = v.verify_currency_icon_at(img6[cy6-half:cy6+half, cx6-half:cx6+half], "chaos", frame_height=H, expected_icon_size=74)
ok_shifted, sc_shifted, _ = v.verify_currency_icon_at(img2[cy6-half:cy6+half, cx6-half:cx6+half], "chaos", frame_height=H, expected_icon_size=74)
assert ok_same is True and sc_same >= 0.85, (ok_same, sc_same)
assert ok_shifted is False, (ok_shifted, sc_shifted)

# 4. 命中帧免全图大回退 + 先发 stopped 事件再响铃（零延迟直达浮窗）
order_log = []
full_captures = []
bounds = {"left": 0, "top": 0, "right": W, "bottom": H}
preset = {
    "strategy": "chaos",
    "targetGroups": [{
        "id": "g1", "name": "单核", "enabled": True, "matchMode": "any",
        "rules": [{"enabled": True, "keyword": "3 阶神圣动物掉落一个额外丝线", "operator": "none", "value": 0}]
    }],
    "blacklist": [],
}

def fake_capturer(rect, grabber=None):
    if rect["width"] == W and rect["height"] == H:
        full_captures.append(rect)
    x1, y1 = rect["left"], rect["top"]
    return img6[y1:y1+rect["height"], x1:x1+rect["width"]].copy()

def fake_analyze(frame, **kw):
    # 模拟局部 ROI 命中但通货栏偶发被遮挡（currencyKeys=[]）且卡片正文未被裁切
    return {
        "found": True,
        "rarity": "rare",
        "unidentified": False,
        "corrupted": False,
        "affixLines": ["3 阶神圣动物掉落一个额外丝线"],
        "affixLineItems": [{"text": "3 阶神圣动物掉落一个额外丝线", "region": {"x": 1314, "y": 1000, "width": 380, "height": 32}}],
        "currencies": [],
        "currencyKeys": [],
        "cardRegion": {"x": 1280, "y": 680, "width": 560, "height": 420},
        "bodyRegion": {"x": 1280, "y": 788, "width": 560, "height": 312},
        "trayRegion": {"x": 1240, "y": 1100, "width": 640, "height": 180},
        "metrics": {"locateMs": 15.0, "iconsMs": 0.0, "ocrMs": 60.0, "totalMs": 75.0},
    }

def fake_emit(ev, **kw):
    order_log.append(f"emit:{ev}:{kw.get('stopCode', '')}")

def fake_beep(kind="ok"):
    order_log.append(f"beep:{kind}")

sess = mmr.MapMechanicRollerSession(
    {"preset": preset, "playSoundOnStop": True, "stopOnMouseMove": False},
    stop_event=threading.Event(),
    engine=object(),
    emit_fn=fake_emit,
    foreground_reader=lambda: (True, "Path of Exile", "title", "PathOfExile_x64.exe", bounds),
    poe2_checker=lambda: (False, ""),
    cursor_getter=lambda: (1560, 880),
    cursor_setter=lambda x, y: True,
    click_sender=lambda h, r: True,
    frame_capturer=fake_capturer,
)
with patch.object(mmr, "analyze_mechanic_frame", side_effect=fake_analyze), \
     patch.object(mmr, "play_windows_beep", side_effect=fake_beep):
    res = sess.run_roll()

assert res["stopCode"] == "matched", res
assert len(full_captures) <= 1, f"首帧命中绝不可回退二次全 4K 截屏重算: {full_captures}"
assert "emit:stopped:matched" in order_log and "beep:ok" in order_log, order_log
assert order_log.index("emit:stopped:matched") < order_log.index("beep:ok"), f"必须先发 stopped 事件再响铃: {order_log}"
assert not any(item.startswith("emit:progress:") for item in order_log), f"首帧直接命中时应跳过多余 progress 直出 stopped: {order_log}"

# 5. 第 2 下 OCR 期间卡片从 6 行骤缩为 2 行 -> 点击前瞬时在位复验拦截误点并重截最新帧！
clicks = []
call_seq = {"analyze": 0, "live_img": img6}
def race_capturer(rect, grabber=None):
    src = call_seq["live_img"]
    x1, y1 = rect["left"], rect["top"]
    return src[y1:y1+rect["height"], x1:x1+rect["width"]].copy()

def race_analyze(frame, **kw):
    call_seq["analyze"] += 1
    step = call_seq["analyze"]
    if step == 1:
        # 第 1 下正常返回 6 行未命中，点通货
        return {
            "found": True, "rarity": "rare", "unidentified": False, "corrupted": False,
            "affixLines": ["神圣动物生成率提高 20%"], "affixLineItems": [],
            "currencies": [{"key": "chaos", "name": "混沌石", "confidence": 0.94, "iconSize": 74,
                            "center": {"x": centers6["chaos"][0], "y": centers6["chaos"][1]},
                            "region": {"x": centers6["chaos"][0]-37, "y": cr6["y"]+cr6["height"]+18, "width": 74, "height": 74}}],
            "currencyKeys": ["chaos"],
            "cardRegion": dict(cr6), "bodyRegion": {"x": cr6["x"], "y": cr6["y"]+108, "width": cr6["width"], "height": cr6["height"]-108},
            "trayRegion": {"x": cr6["x"]-40, "y": cr6["y"]+cr6["height"], "width": cr6["width"]+80, "height": 180},
            "metrics": {},
        }
    if step == 2:
        # 第 2 下模拟 OCR 耗时 >60ms，且在 OCR 期间卡片骤缩成 2 行（live_img 切为 img2）！
        time.sleep(0.075)
        call_seq["live_img"] = img2
        return {
            "found": True, "rarity": "rare", "unidentified": False, "corrupted": False,
            "affixLines": ["神圣动物生成率提高 22%"], "affixLineItems": [],
            "currencies": [{"key": "chaos", "name": "混沌石", "confidence": 0.94, "iconSize": 74,
                            "center": {"x": centers6["chaos"][0], "y": centers6["chaos"][1]},
                            "region": {"x": centers6["chaos"][0]-37, "y": cr6["y"]+cr6["height"]+18, "width": 74, "height": 74}}],
            "currencyKeys": ["chaos"],
            "cardRegion": dict(cr6), "bodyRegion": {"x": cr6["x"], "y": cr6["y"]+108, "width": cr6["width"], "height": cr6["height"]-108},
            "trayRegion": {"x": cr6["x"]-40, "y": cr6["y"]+cr6["height"], "width": cr6["width"]+80, "height": 180},
            "metrics": {},
        }
    # 第 3 次重截直接返回已命中停机
    return {
        "found": True, "rarity": "rare", "unidentified": False, "corrupted": False,
        "affixLines": ["3 阶神圣动物掉落一个额外丝线"], "affixLineItems": [],
        "currencies": [], "currencyKeys": [],
        "cardRegion": dict(cr2), "bodyRegion": {"x": cr2["x"], "y": cr2["y"]+108, "width": cr2["width"], "height": cr2["height"]-108},
        "trayRegion": {"x": cr2["x"]-40, "y": cr2["y"]+cr2["height"], "width": cr2["width"]+80, "height": 180},
        "metrics": {},
    }

cursor_pos = [1560, 880]
def rec_set_cursor(x, y):
    cursor_pos[0], cursor_pos[1] = x, y
    return True
def rec_click(h, r):
    clicks.append(tuple(cursor_pos))
    return True

sess2 = mmr.MapMechanicRollerSession(
    {"preset": preset, "playSoundOnStop": False, "stopOnMouseMove": False, "afterClickDelayMs": 80, "operation_delay_ms": 15},
    stop_event=threading.Event(),
    engine=object(),
    emit_fn=lambda *_a, **_kw: None,
    foreground_reader=lambda: (True, "Path of Exile", "title", "PathOfExile_x64.exe", bounds),
    poe2_checker=lambda: (False, ""),
    cursor_getter=lambda: tuple(cursor_pos),
    cursor_setter=rec_set_cursor,
    click_sender=rec_click,
    frame_capturer=race_capturer,
)
with patch.object(mmr, "analyze_mechanic_frame", side_effect=race_analyze):
    res2 = sess2.run_roll()

assert res2["stopCode"] == "matched", res2
assert len(clicks) == 1, f"第 2 下卡片在 OCR 期间骤缩移位，瞬时在位复验必须中止盲点防止误开玩法！实际点击={clicks}"

print("PY_DELAY_AND_ANTI_MISCLICK_OK")
`
  const output = execFileSync(PYTHON_EXE, ['-c', pySuite], { encoding: 'utf8', timeout: 60000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_DELAY_AND_ANTI_MISCLICK_OK')
})

test('底部与通货固定不动、顶部向上长高追踪零裁切 + 通货坐标锁定零漂移 + 国际服180ms RTT抗闪电不抢发与稳态复核', () => {
  const pySuite = `
import sys, time, threading
from unittest.mock import patch
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts').replace(/\\/g, '\\\\')}')
import map_mechanic_vision as v
import map_mechanic_roller as mmr

W, H = 1920, 1080
templates = {k: art for k, _n, art in v.load_currency_templates()}

def build_bottom_anchored_card(affix_specs, *, fixed_bottom_y=420, currencies=("chaos", "scouring"), lightning_fx=False):
    img = np.full((H, W, 3), (38, 42, 48), dtype=np.uint8)
    cx = 1040
    cw, hdr_h = 350, 56
    total_h = hdr_h + 52 + len(affix_specs) * 22 + 12
    by2 = int(fixed_bottom_y)
    cy = by2 - total_h
    by1 = cy + hdr_h
    guard_y = by1 + 10
    div_y_draw = by1 + 36
    line_ys = [by1 + 46 + i * 22 for i in range(len(affix_specs))]
    cv2.rectangle(img, (cx, cy), (cx + cw, by1), (22, 26, 30), -1)
    cv2.rectangle(img, (cx, cy), (cx + cw, by1), (72, 162, 210), 2)
    cv2.rectangle(img, (cx + 4, cy + 4), (cx + 40, by1 - 4), (66, 152, 198), -1)
    cv2.rectangle(img, (cx + cw - 40, cy + 4), (cx + cw - 4, by1 - 4), (66, 152, 198), -1)
    cv2.rectangle(img, (cx, by1), (cx + cw, by2), (12, 12, 14), -1)
    cv2.rectangle(img, (cx + 42, div_y_draw), (cx + cw - 42, div_y_draw + 2), (72, 128, 168), -1)
    cv2.rectangle(img, (cx, by2), (cx + cw, by2 + 2), (76, 128, 158), -1)
    if lightning_fx:
        # 模拟半透明黑底后方穿过极亮青白闪电与亮绿球（文字绘制在顶层保持不变！）
        fx = np.zeros_like(img, dtype=np.int16)
        cv2.line(fx, (cx + 15, by1 + 6), (cx + cw - 15, by2 - 6), (86, 80, 74), 14)
        cv2.circle(fx, (cx + cw // 2, (by1 + by2) // 2), 26, (30, 88, 36), -1)
        img[by1:by2, cx:cx+cw] = np.clip(img[by1:by2, cx:cx+cw].astype(np.int16) + fx[by1:by2, cx:cx+cw], 0, 255).astype(np.uint8)
    pil_img = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(pil_img)
    font_title = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 17)
    font_body = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 15)
    draw.text((cx + 125, cy + 4), '肥沃 灌木丛', font=font_title, fill=(255, 255, 119))
    draw.text((cx + 140, cy + 28), '野性根须', font=font_title, fill=(255, 255, 119))
    draw.text((cx + 112, guard_y), '由神圣动物守卫', font=font_body, fill=(196, 196, 196))
    for idx, (txt, rgb) in enumerate(affix_specs):
        draw.text((cx + 16, line_ys[idx]), txt, font=font_body, fill=rgb)
    img = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)
    icon_h = 36
    ty = by2 + 12
    start_x = cx + (cw - len(currencies) * 56) // 2
    icon_centers = {}
    for idx, key in enumerate(currencies):
        art = templates[key]
        iw = int(round(icon_h * art.shape[1] / art.shape[0]))
        scaled = cv2.resize(art, (iw, icon_h), interpolation=cv2.INTER_AREA)
        ix = start_x + idx * 56
        cv2.rectangle(img, (ix - 6, ty - 6), (ix + iw + 6, ty + icon_h + 6), (14, 14, 16), -1)
        alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
        roi_icon = img[ty:ty+icon_h, ix:ix+iw].astype(np.float32)
        img[ty:ty+icon_h, ix:ix+iw] = np.uint8(scaled[:, :, :3] * alpha + roi_icon * (1.0 - alpha))
        icon_centers[key] = (ix + iw // 2, ty + icon_h // 2)
    return img, {"x": cx, "y": cy, "width": cw, "height": by2 - cy}, {"x": cx, "y": by1, "width": cw, "height": by2 - by1}, icon_centers

# 1. 底部与通货固定不动：1 行短卡 -> 6 行长卡（顶部大幅上移）追踪 ROI 零裁切 + 同通货点击坐标被闪电伪峰值拉偏时强制锁死原坐标！
img_1line, cr_1, br_1, centers_1 = build_bottom_anchored_card([("神圣动物生成率提高 18%", (136, 136, 255))])
img_6line, cr_6, br_6, centers_6 = build_bottom_anchored_card([
    ("神圣动物生成率提高 55%", (136, 136, 255)),
    ("额外生成 4 只魔法 2 阶神圣动物", (136, 136, 255)),
    ("遭遇战完成时释放的荒林鬼灵提高 52%", (136, 136, 255)),
    ("神圣动物掉落的命能数量提高 81%", (136, 136, 255)),
    ("神圣动物提供的经验值提高 213%", (136, 136, 255)),
    ("神圣动物为稀有的几率提高 40%", (136, 136, 255)),
])
assert cr_1["y"] + cr_1["height"] == cr_6["y"] + cr_6["height"] == 420
assert centers_1["chaos"] == centers_6["chaos"]
assert cr_6["y"] < cr_1["y"] - 100
roi_1 = mmr._compute_tracking_roi(cr_1, W, H)
assert roi_1 is not None and roi_1[1] <= cr_6["y"] - 40, f"1行短卡洗成6行长卡时顶部冲出 ROI: {roi_1} vs {cr_6}"
assert roi_1[1] + roi_1[3] >= centers_6["chaos"][1] + 50, f"追踪 ROI 底部未包住固定通货栏: {roi_1} vs {centers_6}"

# 验证 _validate_currency_click_target 拦截偏离固定通货栏水平带 (locked_tray_y) 的误点
ok_y_jump, reason_y = mmr._validate_currency_click_target(
    {"center": {"x": centers_6["chaos"][0], "y": centers_6["chaos"][1] + 34}, "iconSize": 36},
    cr_6, win_w=W, win_h=H, currency_key="chaos", tray_count=2,
    locked_card_bottom=420.0, locked_tray_y=float(centers_6["chaos"][1]),
)
assert not ok_y_jump and reason_y == "tray_y_jump", (ok_y_jump, reason_y)

# 验证第 2 下视觉结果被旁边闪电伪峰值拉偏 (x+95, y+22)，但原位微块复验通过 -> 强制锁死原固定通货坐标零漂移！
bounds = {"left": 0, "top": 0, "right": W, "bottom": H}
preset = {
    "strategy": "chaos",
    "targetGroups": [{
        "id": "g1", "name": "命能高Roll", "enabled": True, "matchMode": "all",
        "rules": [{"enabled": True, "keyword": "命能数量提高", "operator": ">=", "value": 100}]
    }],
    "blacklist": [],
}
clicks_lock = []
cur_pt = [1200, 360]
seq_lock = {"n": 0}
def lock_capturer(rect, grabber=None):
    src = img_1line if len(clicks_lock) == 0 else img_6line
    return src[rect["top"]:rect["top"]+rect["height"], rect["left"]:rect["left"]+rect["width"]].copy()
def lock_analyze(frame, **kw):
    seq_lock["n"] += 1
    clk_n = len(clicks_lock)
    if clk_n == 0:
        return {
            "found": True, "rarity": "rare", "unidentified": False, "corrupted": False,
            "affixLines": ["神圣动物生成率提高 18%"], "affixLineItems": [],
            "currencies": [
                {"key": "chaos", "name": "混沌石", "confidence": 0.95, "iconSize": 36,
                 "center": {"x": centers_1["chaos"][0], "y": centers_1["chaos"][1]},
                 "region": {"x": centers_1["chaos"][0]-18, "y": centers_1["chaos"][1]-18, "width": 36, "height": 36}},
                {"key": "scouring", "name": "重铸石", "confidence": 0.96, "iconSize": 36,
                 "center": {"x": centers_1["scouring"][0], "y": centers_1["scouring"][1]},
                 "region": {"x": centers_1["scouring"][0]-18, "y": centers_1["scouring"][1]-18, "width": 36, "height": 36}},
            ],
            "currencyKeys": ["chaos", "scouring"],
            "cardRegion": dict(cr_1), "bodyRegion": dict(br_1),
            "trayRegion": {"x": cr_1["x"]-20, "y": 416, "width": cr_1["width"]+40, "height": 90},
            "metrics": {},
        }
    if clk_n == 1:
        # 卡片长高到 6 行（底边不动），且视觉误报混沌石被闪电拉偏了 (x+95, y+22)！
        return {
            "found": True, "rarity": "rare", "unidentified": False, "corrupted": False,
            "affixLines": ["神圣动物掉落的命能数量提高 81%"], "affixLineItems": [],
            "currencies": [
                {"key": "chaos", "name": "混沌石", "confidence": 0.81, "fxMatched": True, "iconSize": 36,
                 "center": {"x": centers_6["chaos"][0] + 95, "y": centers_6["chaos"][1] + 22},
                 "region": {"x": centers_6["chaos"][0] + 77, "y": centers_6["chaos"][1] + 4, "width": 36, "height": 36}},
                {"key": "scouring", "name": "重铸石", "confidence": 0.96, "iconSize": 36,
                 "center": {"x": centers_6["scouring"][0], "y": centers_6["scouring"][1]},
                 "region": {"x": centers_6["scouring"][0]-18, "y": centers_6["scouring"][1]-18, "width": 36, "height": 36}},
            ],
            "currencyKeys": ["chaos", "scouring"],
            "cardRegion": dict(cr_6), "bodyRegion": dict(br_6),
            "trayRegion": {"x": cr_6["x"]-20, "y": 416, "width": cr_6["width"]+40, "height": 90},
            "metrics": {},
        }
    return {
        "found": True, "rarity": "rare", "unidentified": False, "corrupted": False,
        "affixLines": ["神圣动物掉落的命能数量提高 112%"], "affixLineItems": [],
        "currencies": [], "currencyKeys": [],
        "cardRegion": dict(cr_6), "bodyRegion": dict(br_6),
        "trayRegion": {"x": cr_6["x"]-20, "y": 416, "width": cr_6["width"]+40, "height": 90},
        "metrics": {},
    }

sess_lock = mmr.MapMechanicRollerSession(
    {"preset": preset, "playSoundOnStop": False, "stopOnMouseMove": False, "afterClickDelayMs": 80, "operation_delay_ms": 15, "matchSteadyVerifyMs": 0},
    stop_event=threading.Event(),
    engine=object(),
    emit_fn=lambda *_a, **_kw: None,
    foreground_reader=lambda: (True, "Path of Exile", "title", "PathOfExile_x64.exe", bounds),
    poe2_checker=lambda: (False, ""),
    cursor_getter=lambda: tuple(cur_pt),
    cursor_setter=lambda x, y: (cur_pt.__setitem__(0, x), cur_pt.__setitem__(1, y), True)[2],
    click_sender=lambda h, r: (clicks_lock.append(tuple(cur_pt)), True)[1],
    frame_capturer=lock_capturer,
)
with patch.object(mmr, "analyze_mechanic_frame", side_effect=lock_analyze):
    res_lock = sess_lock.run_roll()
assert res_lock["stopCode"] == "matched", res_lock
assert clicks_lock == [centers_1["chaos"], centers_1["chaos"]], f"第 2 下必须锁死固定通货坐标零漂移: {clicks_lock} vs {centers_1['chaos']}"

# 2. 国际服 180ms RTT + 半透明闪电干扰下，绝不在途抢发第 2 击洗过头，且命中瞬间 <30ms 发 match_preview！
img_old, cr_old, br_old, centers_old = build_bottom_anchored_card([("神圣动物掉落的命能数量提高 60%", (136, 136, 255))], lightning_fx=False)
img_old_lit, _, _, _ = build_bottom_anchored_card([("神圣动物掉落的命能数量提高 60%", (136, 136, 255))], lightning_fx=True)
img_hit, cr_hit, br_hit, _ = build_bottom_anchored_card([
    ("额外生成 3 只稀有 3 阶神圣动物", (136, 136, 255)),
    ("神圣动物掉落的命能数量提高 112%", (136, 136, 255)),
])
img_overrolled, cr_ov, br_ov, _ = build_bottom_anchored_card([
    ("额外生成 12 只魔法 2 阶神圣动物", (136, 136, 255)),
    ("神圣动物掉落的命能数量提高 81%", (136, 136, 255)),
])

# 2a. 验证抗闪电重绘探针对半透明闪电穿透免疫，对真实换词敏感
t_old = mmr._compute_body_repaint_thumb(img_old[br_old["y"]+4:br_old["y"]+br_old["height"]-4, br_old["x"]+16:br_old["x"]+br_old["width"]-16])
t_lit = mmr._compute_body_repaint_thumb(img_old_lit[br_old["y"]+4:br_old["y"]+br_old["height"]-4, br_old["x"]+16:br_old["x"]+br_old["width"]-16])
d_lit = np.abs(t_lit - t_old)
assert float(d_lit.mean()) < 3.8 and float(d_lit.mean(axis=1).max()) < 11.5, f"闪电穿透误触发重绘探针: mean={d_lit.mean():.2f}, row_max={d_lit.mean(axis=1).max():.2f}"

# 2b. 国际服 180ms RTT：点击第 1 击后，即使第 1 次重读仍为旧词条（模拟提前唤醒），RTT 同文防重击铁律严禁发出第 2 击，
#     等到 180ms 回包落地命中后，立即 <30ms 发 match_preview，220ms 稳态确认后发 stopped(alreadyPreviewed=True)！
rtt_state = {"click_at": 0.0, "clicks": 0, "events": [], "hit_seen_at": 0.0}
def rtt_capturer(rect, grabber=None):
    if rtt_state["clicks"] == 0:
        src = img_old
    elif (time.monotonic() - rtt_state["click_at"]) * 1000.0 < 180.0:
        src = img_old_lit
    else:
        src = img_hit
    return src[rect["top"]:rect["top"]+rect["height"], rect["left"]:rect["left"]+rect["width"]].copy()

def rtt_analyze(frame, **kw):
    landed = rtt_state["clicks"] >= 1 and (time.monotonic() - rtt_state["click_at"]) * 1000.0 >= 180.0
    if not landed:
        return {
            "found": True, "rarity": "rare", "unidentified": False, "corrupted": False,
            "affixLines": ["神圣动物掉落的命能数量提高 60%"], "affixLineItems": [],
            "currencies": [
                {"key": "chaos", "name": "混沌石", "confidence": 0.95, "iconSize": 36,
                 "center": {"x": centers_old["chaos"][0], "y": centers_old["chaos"][1]},
                 "region": {"x": centers_old["chaos"][0]-18, "y": centers_old["chaos"][1]-18, "width": 36, "height": 36}},
            ],
            "currencyKeys": ["chaos"],
            "cardRegion": dict(cr_old), "bodyRegion": dict(br_old),
            "trayRegion": {"x": cr_old["x"]-20, "y": 416, "width": cr_old["width"]+40, "height": 90},
            "metrics": {},
        }
    if rtt_state["hit_seen_at"] == 0.0:
        rtt_state["hit_seen_at"] = time.monotonic()
    return {
        "found": True, "rarity": "rare", "unidentified": False, "corrupted": False,
        "affixLines": ["额外生成 3 只稀有 3 阶神圣动物", "神圣动物掉落的命能数量提高 112%"],
        "affixLineItems": [{"text": "神圣动物掉落的命能数量提高 112%", "region": {"x": cr_hit["x"]+16, "y": br_hit["y"]+68, "width": 260, "height": 20}}],
        "currencies": [], "currencyKeys": [],
        "cardRegion": dict(cr_hit), "bodyRegion": dict(br_hit),
        "trayRegion": {"x": cr_hit["x"]-20, "y": 416, "width": cr_hit["width"]+40, "height": 90},
        "metrics": {},
    }

def rtt_emit(ev, **kw):
    rtt_state["events"].append((ev, time.monotonic(), kw))

def rtt_click(h, r):
    rtt_state["clicks"] += 1
    rtt_state["click_at"] = time.monotonic()
    return True

sess_rtt = mmr.MapMechanicRollerSession(
    {"preset": preset, "playSoundOnStop": False, "stopOnMouseMove": False, "afterClickDelayMs": 80, "operation_delay_ms": 15, "inFlightRttGuardMs": 600, "matchSteadyVerifyMs": 140},
    stop_event=threading.Event(),
    engine=object(),
    emit_fn=rtt_emit,
    foreground_reader=lambda: (True, "Path of Exile", "title", "PathOfExile_x64.exe", bounds),
    poe2_checker=lambda: (False, ""),
    cursor_getter=lambda: (1200, 360),
    cursor_setter=lambda x, y: True,
    click_sender=rtt_click,
    frame_capturer=rtt_capturer,
)
with patch.object(mmr, "analyze_mechanic_frame", side_effect=rtt_analyze):
    res_rtt = sess_rtt.run_roll()

assert res_rtt["stopCode"] == "matched", res_rtt
assert rtt_state["clicks"] == 1, f"国际服 180ms RTT + 闪电干扰下严禁抢发第 2 击洗过头！实际点击={rtt_state['clicks']}"
preview_evs = [item for item in rtt_state["events"] if item[0] == "match_preview"]
stopped_evs = [item for item in rtt_state["events"] if item[0] == "stopped"]
assert len(preview_evs) == 1 and len(stopped_evs) == 1, [e[0] for e in rtt_state["events"]]
preview_latency_ms = (preview_evs[0][1] - rtt_state["hit_seen_at"]) * 1000.0
assert preview_latency_ms < 30.0, f"命中瞬间 match_preview 必须 <30ms 极速发出: {preview_latency_ms:.1f}ms"
assert stopped_evs[0][2].get("alreadyPreviewed") is True, stopped_evs[0][2]
preview_timing = preview_evs[0][2]["matchTiming"]
final_timing = stopped_evs[0][2]["matchTiming"]
assert "verifyMs" not in preview_timing
assert final_timing["decidedAt"] == preview_timing["decidedAt"]
assert final_timing["verifyMs"] >= 135
assert stopped_evs[0][2]["observation"]["affixLines"] == ["额外生成 3 只稀有 3 阶神圣动物", "神圣动物掉落的命能数量提高 112%"]

# 3. 命中后稳态复核期间发生极端滞后回包覆盖成未命中词条 -> 撤回误命中(match_reverted)、继续洗到真正稳定命中！
rev_state = {"clicks": 0, "preview_at": 0.0, "events": [], "stage": 0}
def rev_capturer(rect, grabber=None):
    # stage 0: old; stage 1 (click 1): hit -> 50ms after preview becomes overrolled!; stage 2 (click 2): stable hit!
    if rev_state["clicks"] == 0:
        src = img_old
    elif rev_state["clicks"] == 1:
        if rev_state["preview_at"] > 0.0 and (time.monotonic() - rev_state["preview_at"]) * 1000.0 >= 50.0:
            src = img_overrolled
        else:
            src = img_hit
    else:
        src = img_hit
    return src[rect["top"]:rect["top"]+rect["height"], rect["left"]:rect["left"]+rect["width"]].copy()

def rev_analyze(frame, **kw):
    if rev_state["clicks"] == 0:
        return {
            "found": True, "rarity": "rare", "unidentified": False, "corrupted": False,
            "affixLines": ["神圣动物掉落的命能数量提高 60%"], "affixLineItems": [],
            "currencies": [{"key": "chaos", "name": "混沌石", "confidence": 0.95, "iconSize": 36,
                            "center": {"x": centers_old["chaos"][0], "y": centers_old["chaos"][1]},
                            "region": {"x": centers_old["chaos"][0]-18, "y": centers_old["chaos"][1]-18, "width": 36, "height": 36}}],
            "currencyKeys": ["chaos"], "cardRegion": dict(cr_old), "bodyRegion": dict(br_old),
            "trayRegion": {"x": cr_old["x"]-20, "y": 416, "width": cr_old["width"]+40, "height": 90}, "metrics": {},
        }
    if rev_state["clicks"] == 1 and rev_state["preview_at"] > 0.0:
        # 稳态复核阶段读到滞后覆盖后的未命中词条
        return {
            "found": True, "rarity": "rare", "unidentified": False, "corrupted": False,
            "affixLines": ["额外生成 12 只魔法 2 阶神圣动物", "神圣动物掉落的命能数量提高 81%"], "affixLineItems": [],
            "currencies": [{"key": "chaos", "name": "混沌石", "confidence": 0.95, "iconSize": 36,
                            "center": {"x": centers_old["chaos"][0], "y": centers_old["chaos"][1]},
                            "region": {"x": centers_old["chaos"][0]-18, "y": centers_old["chaos"][1]-18, "width": 36, "height": 36}}],
            "currencyKeys": ["chaos"], "cardRegion": dict(cr_ov), "bodyRegion": dict(br_ov),
            "trayRegion": {"x": cr_ov["x"]-20, "y": 416, "width": cr_ov["width"]+40, "height": 90}, "metrics": {},
        }
    affix_final = ["神圣动物掉落的命能数量提高 138%"] if rev_state["clicks"] >= 2 else ["神圣动物掉落的命能数量提高 112%"]
    return {
        "found": True, "rarity": "rare", "unidentified": False, "corrupted": False,
        "affixLines": affix_final, "affixLineItems": [],
        "currencies": [], "currencyKeys": [], "cardRegion": dict(cr_hit), "bodyRegion": dict(br_hit),
        "trayRegion": {"x": cr_hit["x"]-20, "y": 416, "width": cr_hit["width"]+40, "height": 90}, "metrics": {},
    }

def rev_emit(ev, **kw):
    rev_state["events"].append((ev, kw))
    if ev == "match_preview" and rev_state["preview_at"] == 0.0:
        rev_state["preview_at"] = time.monotonic()

sess_rev = mmr.MapMechanicRollerSession(
    {"preset": preset, "playSoundOnStop": False, "stopOnMouseMove": False, "afterClickDelayMs": 80, "operation_delay_ms": 15, "inFlightRttGuardMs": 0, "matchSteadyVerifyMs": 120},
    stop_event=threading.Event(),
    engine=object(),
    emit_fn=rev_emit,
    foreground_reader=lambda: (True, "Path of Exile", "title", "PathOfExile_x64.exe", bounds),
    poe2_checker=lambda: (False, ""),
    cursor_getter=lambda: (1200, 360),
    cursor_setter=lambda x, y: True,
    click_sender=lambda h, r: (rev_state.__setitem__("clicks", rev_state["clicks"] + 1), True)[1],
    frame_capturer=rev_capturer,
)
with patch.object(mmr, "analyze_mechanic_frame", side_effect=rev_analyze):
    res_rev = sess_rev.run_roll()

ev_names = [e[0] for e in rev_state["events"]]
assert res_rev["stopCode"] == "result_unknown", res_rev
assert "match_reverted" in ev_names, f"滞后回包覆盖成未命中词条时必须发出 match_reverted 撤回误命中浮窗: {ev_names}"
assert rev_state["clicks"] == 1, f"命中即冻结输入，滞后回包覆盖后严禁静默恢复继续洗产生第 2 击: {rev_state['clicks']}"
assert res_rev["observation"]["affixLines"] == ["额外生成 12 只魔法 2 阶神圣动物", "神圣动物掉落的命能数量提高 81%"], res_rev["observation"]

# 4. 视觉回归：双行稀有标题第 2 行「野性根须」即使强光/无分隔线也绝不混入 affixLines，且紧贴边缘零首尾削边！
eng = v.get_ocr_engine()
obs_card = v.analyze_mechanic_frame(img_6line, engine=eng)
assert obs_card.get("found"), obs_card
assert "野性根须" not in obs_card.get("affixLines", []), obs_card
assert len(obs_card["affixLines"]) == 6, obs_card["affixLines"]
cls_swallowed = v.classify_body_lines([
    {"text": "野性根须", "color": "gold", "region": {"x": 120, "y": 2, "width": 80, "height": 18}},
    {"text": "由神圣动物守卫", "color": "blue", "region": {"x": 100, "y": 36, "width": 120, "height": 18}},
    {"text": "神圣动物掉落的命能数量提高 112%", "color": "blue", "region": {"x": 16, "y": 72, "width": 260, "height": 18}},
], divider_y=None)
assert cls_swallowed["affixLines"] == ["神圣动物掉落的命能数量提高 112%"], cls_swallowed

print("PY_BOTTOM_ANCHOR_RTT_STEADY_OK")
`
  const output = execFileSync(PYTHON_EXE, ['-c', pySuite], { encoding: 'utf8', timeout: 60000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_BOTTOM_ANCHOR_RTT_STEADY_OK')
})

test('主进程与前端 Store 联测：match_preview 秒弹浮窗且零动态翻转防截屏、match_reverted 撤回、stopped 100% 同步识别正文', async () => {
  setActivePinia(createPinia())
  const store = useMapMechanicRollerStore()

  const overlayCalls = []
  const fakeOverlay = {
    prime: () => overlayCalls.push({ type: 'prime' }),
    clearHighlights: () => overlayCalls.push({ type: 'clearHighlights' }),
    setCaptureActiveLock: val => overlayCalls.push({ type: 'captureLock', val }),
    setCaptureProtected: val => overlayCalls.push({ type: 'protect', val }),
    showForStatus: payload => overlayCalls.push({
      type: 'showForStatus',
      event: payload.event,
      stopCode: payload.lastStopCode,
      affixes: payload.lastObservation?.affixLines || []
    }),
    hide: () => overlayCalls.push({ type: 'hide' })
  }

  const fakeChild = Object.assign(new EventEmitter(), {
    pid: 4242,
    killed: false,
    exitCode: null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill() { this.killed = true; this.exitCode = 0 }
  })

  const mgr = new MapMechanicRollerManager({
    python: { detectPythonPath: () => 'python' },
    feedbackOverlay: fakeOverlay,
    elevatedAutomation: null,
    spawnOperation: () => {
      setTimeout(() => {
        fakeChild.stdout.write(`EVENT ${JSON.stringify({ event: 'ready' })}\n`)
      }, 5)
      return fakeChild
    },
    stopProcess: async () => { fakeChild.killed = true; fakeChild.exitCode = 0; return true },
    onStatus: payload => {
      store.applyStatus(payload)
    }
  })

  const cfg = { ...createDefaultMechanicRollerConfig('cn'), enabled: true }
  mgr.syncRuntimeConfig({ enabled: true, config: cfg })
  await mgr.ensureWorker()

  await mgr.start({ config: cfg, preset: cfg.presets[0] })

  // 1. 命中瞬间收到 match_preview：立即弹出浮窗且不触发任何动态 setContentProtection / captureLock 翻转，同时主界面正文立刻同步
  const previewObs = { found: true, rarity: 'rare', affixLines: ['神圣动物掉落的命能数量提高 112%'] }
  const previewDec = { stop: true, stopCode: 'matched', reason: '命中命能 112%' }
  fakeChild.stdout.write(`EVENT ${JSON.stringify({
    event: 'match_preview',
    stopCode: 'matched',
    reason: '命中命能 112%',
    operations: 3,
    observation: previewObs,
    decision: previewDec,
    matchedScreenRegions: [{ left: 1100, top: 200, width: 280, height: 20, text: '神圣动物掉落的命能数量提高 112%' }]
  })}\n`)
  assert.equal(overlayCalls.filter(c => c.type === 'showForStatus' && c.stopCode === 'matched').length, 1)
  assert.equal(overlayCalls.filter(c => c.type === 'captureLock' || c.type === 'protect').length, 0, '常驻防截屏模式下运行期严禁触发动态防截屏切换')
  assert.deepEqual(store.recognitionHistory[0]?.observation?.affixLines, ['神圣动物掉落的命能数量提高 112%'])

  // 2. 若稳态复核发现被滞后回包洗掉了：收到 match_reverted -> 立即 hide() 撤回误命中浮窗并同步最新词条
  const revertedObs = { found: true, rarity: 'rare', affixLines: ['额外生成 12 只魔法 2 阶神圣动物', '神圣动物掉落的命能数量提高 81%'] }
  fakeChild.stdout.write(`EVENT ${JSON.stringify({
    event: 'match_reverted',
    operations: 3,
    observation: revertedObs,
    decision: { action: 'click', stop: false, currency: 'chaos', reason: '继续洗' }
  })}\n`)
  assert.equal(overlayCalls.at(-2)?.type === 'hide' || overlayCalls.some(c => c.type === 'hide'), true, '撤回误命中必须立即隐藏浮窗')
  assert.deepEqual(store.recognitionHistory[0]?.observation?.affixLines, ['额外生成 12 只魔法 2 阶神圣动物', '神圣动物掉落的命能数量提高 81%'])

  // 3. 再次命中并稳态确认（alreadyPreviewed=true）：stopped 不重复闪烁浮窗，且零动态翻转防截屏，保持正文 100% 同步
  const finalObs = { found: true, rarity: 'rare', affixLines: ['神圣动物掉落的命能数量提高 138%'] }
  const finalDec = { stop: true, stopCode: 'matched', reason: '命中命能 138%' }
  fakeChild.stdout.write(`EVENT ${JSON.stringify({
    event: 'match_preview',
    stopCode: 'matched',
    reason: '命中命能 138%',
    operations: 4,
    observation: finalObs,
    decision: finalDec
  })}\n`)
  const showCountBeforeStop = overlayCalls.filter(c => c.type === 'showForStatus' && c.stopCode === 'matched').length
  fakeChild.stdout.write(`EVENT ${JSON.stringify({
    event: 'stopped',
    stopCode: 'matched',
    reason: '命中命能 138%',
    operations: 4,
    alreadyPreviewed: true,
    observation: finalObs,
    decision: finalDec
  })}\n`)
  const showCountAfterStop = overlayCalls.filter(c => c.type === 'showForStatus' && c.stopCode === 'matched').length
  assert.equal(showCountAfterStop, showCountBeforeStop, 'alreadyPreviewed=true 收口时不应重复重播浮窗入场动画')
  assert.equal(overlayCalls.filter(c => c.type === 'captureLock' || c.type === 'protect').length, 0, 'alreadyPreviewed=true 收口时严禁动态关闭 setContentProtection')
  assert.deepEqual(store.lastObservation?.affixLines, ['神圣动物掉落的命能数量提高 138%'])
  assert.deepEqual(store.recognitionHistory[0]?.observation?.affixLines, ['神圣动物掉落的命能数量提高 138%'])

  // 4. 验证即使发生 observationSeq 复用碰撞，stopped 事件也绝不静默丢弃最新停手词条
  store.applyStatus({
    status: 'idle',
    event: 'stopped',
    observationSeq: store.recognitionHistory[0].observationSeq,
    lastStopCode: 'matched',
    lastStopReason: '复核刷新',
    observation: { found: true, rarity: 'rare', affixLines: ['复核后最新词条 150%'] },
    decision: { stop: true, stopCode: 'matched', reason: '复核刷新' }
  })
  assert.deepEqual(store.recognitionHistory[0]?.observation?.affixLines, ['复核后最新词条 150%'])

  await mgr.cleanup()
})

test('回归：浮窗 markRendererReady 早于 did-finish-load 仍立刻弹窗 + 4K 向量化定位与通货栏光标首帧 ROI 不裁顶', () => {
  // 1. 验证 Vite 开发态下 onMounted 早于 did-finish-load（isLoadingMainFrame() 仍为 true）时，命中遮罩不被静默丢弃
  let loadingMainFrame = true
  let winInstance = null
  class EarlyReadyWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.closed = false
      this.visible = false
      this.showCalls = 0
      this.sent = []
      this.webContents = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        isCrashed: () => false,
        isLoadingMainFrame: () => loadingMainFrame,
        send: (ch, payload) => this.sent.push({ ch, payload })
      })
      winInstance = this
    }
    setTitle() {}
    setAlwaysOnTop() {}
    setFocusable() {}
    setIgnoreMouseEvents() {}
    setContentProtection() {}
    loadURL() {}
    loadFile() {}
    setBounds() {}
    showInactive() { this.visible = true; this.showCalls += 1 }
    moveTop() {}
    isVisible() { return this.visible }
    hide() { this.visible = false }
    isDestroyed() { return this.closed }
    close() { this.closed = true }
  }
  const overlay = new MechanicFeedbackOverlayManager({
    BrowserWindowClass: EarlyReadyWindow,
    screenApi: {
      screenToDipRect: (_w, r) => ({ x: Math.round(r.x / 1.75), y: Math.round(r.y / 1.75), width: Math.round(r.width / 1.75), height: Math.round(r.height / 1.75) }),
      getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 2195, height: 1235 }, scaleFactor: 1.75 }),
      getCursorScreenPoint: () => ({ x: 500, y: 500 })
    },
    resolveGameBounds: () => ({ left: -12, top: -12, right: 3852, bottom: 2088 }),
    platform: 'win32'
  })
  overlay.showForStatus({
    event: 'stopped',
    lastStopCode: 'matched',
    lastStopReason: '命中测试',
    operations: 2,
    windowBounds: { left: -12, top: -12, right: 3852, bottom: 2088 },
    matchedScreenRegions: [{ left: 1900, top: 450, width: 520, height: 42, text: '额外包含 5 个通货物品', keyword: '额外包含' }]
  })
  overlay.markRendererReady(winInstance.webContents)
  assert.equal(winInstance.showCalls, 1, 'markRendererReady 握手成功后即使 isLoadingMainFrame() 仍为 true 也必须立刻弹出命中遮罩')
  assert.equal(winInstance.sent.at(-1)?.payload?.highlightsVisible, true)
  loadingMainFrame = false
  overlay.close()

  // 2. 验证 Python 侧 2D 向量化游程提取等价性、4K 光标停通货栏不裁顶初始 ROI、以及 grab_bgr 优先零冗余拷贝
  const pySuite = `
import sys
import numpy as np
sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts').replace(/\\/g, '\\\\')}')
import map_mechanic_vision as v
import map_mechanic_roller as mmr
import poe_runtime_common as prc

# A. _find_longest_true_runs_per_row 与原逐行算法 100% 数值等价
rng = np.random.default_rng(2026)
mask = rng.random((80, 320)) > 0.45
mask[5, :] = True        # 超出 max_len 的满行必须被过滤
mask[10, :] = False      # 全空行
mask[20, 40:160] = True  # 合法游程 120
mask[20, 180:210] = True # 同行较短游程 30

def ref_runs(m, lo, hi, max_r=None):
    out = []
    limit = m.shape[0] if max_r is None else min(m.shape[0], max_r)
    for r_i in range(limit):
        row = m[r_i]
        if not np.any(row):
            continue
        padded = np.concatenate(([False], row, [False]))
        diffs = np.diff(padded.astype(np.int8))
        starts = np.flatnonzero(diffs == 1)
        ends = np.flatnonzero(diffs == -1)
        lengths = ends - starts
        best_i = int(np.argmax(lengths))
        ln = int(lengths[best_i])
        if lo <= ln <= hi:
            out.append((r_i, int(starts[best_i]), int(ends[best_i]), ln))
    return out

assert v._find_longest_true_runs_per_row(mask, 20, 150) == ref_runs(mask, 20, 150), 'full rows mismatch'
assert v._find_longest_true_runs_per_row(mask, 20, 150, max_rows=30) == ref_runs(mask, 20, 150, max_r=30), 'max_rows mismatch'

# B. 4K 下光标停在通货栏下方 (y=720) 时，_compute_initial_anchor_roi 必须向上覆盖至顶边 y=0 不裁切 6 词满词长卡
roi = mmr._compute_initial_anchor_roi((2100.0, 720.0), 3840, 2160)
assert roi is not None
ox, oy, rw, rh = roi
assert oy == 0, f'expected oy=0 to avoid clipping tall 6-affix card, got {oy}'
assert oy + rh >= 1200, f'expected bottom >= 1200 to cover currency tray, got {oy + rh}'

# C. capture_region_bgr 优先调用 grab_bgr（零冗余拷贝）并向后兼容仅提供 grab() 的测试替身
called = []
class FastGrabber:
    def grab_bgr(self, rect):
        called.append('grab_bgr')
        return np.zeros((rect['height'], rect['width'], 3), dtype=np.uint8)
    def grab(self, rect):
        called.append('grab')
        raise AssertionError('should prefer grab_bgr')
out_fast = prc.capture_region_bgr({'left': 0, 'top': 0, 'width': 16, 'height': 12}, grabber=FastGrabber())
assert called == ['grab_bgr'] and out_fast.shape == (12, 16, 3)

class LegacyGrabber:
    def grab(self, rect):
        return np.zeros((rect['height'], rect['width'], 4), dtype=np.uint8)
out_legacy = prc.capture_region_bgr({'left': 0, 'top': 0, 'width': 16, 'height': 12}, grabber=LegacyGrabber())
assert out_legacy.shape == (12, 16, 3)
print('PY_LIVE_REGRESSION_OK')
`
  const output = execFileSync(PYTHON_EXE, ['-c', pySuite], { encoding: 'utf8', timeout: 60000 })
  assert.equal(output.trim().split(/\r?\n/).at(-1), 'PY_LIVE_REGRESSION_OK')
})

test('玩法命中框在混合 DPI 副屏按本屏原点还原，紧凑态保留四边和徽标', () => {
  const displays = [
    { bounds: { x: 0, y: 0, width: 2195, height: 1235 }, scaleFactor: 1.75 },
    { bounds: { x: 2195, y: 0, width: 2560, height: 1440 }, scaleFactor: 1.5 }
  ]
  const screen = {
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => displays[0],
    getDisplayMatching: () => displays[1],
    dipToScreenPoint: p => ({ x: p.x === 2195 ? 3840 : 0, y: 0 }),
    screenToDipRect: (_, r) => {
      if (r.width !== 3840) throw Error('rectangle conversion unavailable')
      return displays[1].bounds
    }
  }
  const game = { left: 3840, top: 0, right: 7680, bottom: 2160 }
  for (const left of [3840, 5535, 6580]) {
    const layout = computeMechanicOverlayLayout(game, [{ left, top: 840, width: 1100, height: 45 }], screen, 'win32')
    const compact = computeCompactHighlightsLayout(layout.bounds, layout.highlightBoxes, layout.targetArea)
    for (const { bounds, highlightBoxes: [box] } of [layout, compact]) {
      const x = 3840 + (bounds.x + box.x - 2195) * 1.5
      const y = (bounds.y + box.y) * 1.5
      assert.ok(Math.abs(x - Math.max(3840, left - 12)) <= 2, String(x))
      assert.ok(Math.abs(x + box.width * 1.5 - Math.min(7680, left + 1112)) <= 2)
      assert.equal(y, 834)
      assert.equal(y + box.height * 1.5, 891)
      assert.ok(box.x >= 0 && box.x + box.width <= bounds.width)
      assert.ok(box.badgeSide === 'left' ? box.x >= 60 : bounds.width - box.x - box.width >= 60)
    }
  }
})

test('玩法洗词独立浮窗冷启动不等待主界面模块，预览参数也能保留', () => {
  const script = `
    import assert from 'node:assert/strict'
    import { registerHooks } from 'node:module'
    globalThis.window = { location: { hash: '#/mechanic-feedback-overlay?preview=matched_highlight' } }
    registerHooks({ load(url, context, next) {
      if (url.endsWith('/src/main.js')) throw new Error('main graph blocked')
      if (url.endsWith('/src/startup/mechanicFeedback.js')) {
        return { format: 'module', source: 'export function mountMechanicFeedback(){window.started = window.location.hash}', shortCircuit: true }
      }
      return next(url, context)
    } })
    await import('./src/startup/bootstrap.js')
    await new Promise(setImmediate)
    assert.equal(window.started, window.location.hash, window.__bootstrapError)
  `
  execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, windowsHide: true })
})

test('回归(FB-20261222-B8DB66F4)：亮沙碎石地形+半透明透底庄园卡+光标悬停混沌石Tooltip下精准锁卡与零误检', () => {
  const pyCheck = `
import json, sys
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

# 1. 复现 1707x996 窗口模式亮沙地（暮色沙丘）+ 左侧高密碎石暗裂隙 + 顶部 Buff 栏
W, H = 1707, 996
rng = np.random.default_rng(20261223)
bg = np.full((H, W, 3), (33, 111, 153), dtype=np.uint8)
# 左侧与中上部铺设贴合卡片左边的碎石暗缝（模拟暮色沙丘岩壁，约 38% 暗裂隙 + 45% 黄橙岩面）
for _ in range(950):
    rx = int(rng.integers(0, 760))
    ry = int(rng.integers(50, 900))
    rw = int(rng.integers(6, 26))
    rh = int(rng.integers(5, 22))
    col = (17, 22, 26) if rng.random() < 0.52 else (45, 128, 175)
    cv2.rectangle(bg, (rx, ry), (min(W, rx + rw), min(H, ry + rh)), col, -1)
# 顶部 Buff 栏（y=0..64 暗底与图标框）
bg[0:62, :] = (24, 26, 28)
for bx in range(40, 1460, 64):
    cv2.rectangle(bg, (bx, 4), (bx + 44, 48), (42, 95, 130), -1)

# 2. 绘制悬停混沌石弹出的纯黑物品说明 Tooltip（位于通货栏正下方，且含「未鉴定」说明字样）
tip_x1, tip_y1, tip_w, tip_hh, tip_bh = 644, 338, 496, 32, 92
tip_x2, tip_by1, tip_by2 = tip_x1 + tip_w, tip_y1 + tip_hh, tip_y1 + tip_hh + tip_bh
bg[tip_y1:tip_by1, tip_x1:tip_x2] = (34, 40, 44)
cv2.rectangle(bg, (tip_x1, tip_y1), (tip_x2, tip_y1 + 2), (118, 126, 132), -1)
cv2.rectangle(bg, (tip_x1, tip_by1 - 2), (tip_x2, tip_by1), (118, 126, 132), -1)
bg[tip_by1:tip_by2, tip_x1:tip_x2] = (14, 18, 22)

font_title = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 18)
font_body = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 15)
pil_neg = Image.fromarray(cv2.cvtColor(bg, cv2.COLOR_BGR2RGB))
draw_neg = ImageDraw.Draw(pil_neg)
draw_neg.text((tip_x1 + 205, tip_y1 + 5), '◆混沌石', font=font_title, fill=(195, 185, 165))
draw_neg.text((tip_x1 + 175, tip_by1 + 8), '堆叠数量: 18 / 20', font=font_body, fill=(210, 210, 210))
draw_neg.text((tip_x1 + 145, tip_by1 + 34), '重置一件稀有物品上的所有属性', font=font_body, fill=(136, 136, 255))
draw_neg.text((tip_x1 + 42, tip_by1 + 60), '【混沌石配方】:物品等级60-74的一整套未鉴定金装。', font=font_body, fill=(136, 136, 255))
neg_frame = cv2.cvtColor(np.array(pil_neg), cv2.COLOR_RGB2BGR)

# 负样本：仅保留碎石地形 + 顶部 Buff 栏 + 混沌石 Tooltip（无庄园卡片）必须零误检
assert v.locate_mechanic_cards(neg_frame, max_cards=2) == [], '无卡碎石+混沌石Tooltip必须零误检'
assert v.detect_watchable_mechanic_cards(neg_frame, max_cards=2) == []

# 3. 叠加半透明亮底（BGR=[39,48,56], max_ch=56 > 44）双行金标庄园卡 + 混沌石/重铸石
pos_frame = neg_frame.copy()
x1, y1, cw, hh, bh = 742, 111, 356, 50, 124
x2, by1, by2 = x1 + cw, y1 + hh, y1 + hh + bh
pos_frame[y1:by1, x1:x2] = (24, 34, 42)
cv2.rectangle(pos_frame, (x1, y1), (x2, y1 + 3), (26, 166, 208), -1)
cv2.rectangle(pos_frame, (x1, by1 - 3), (x2, by1), (26, 166, 208), -1)
cv2.rectangle(pos_frame, (x1 + 6, y1 + 6), (x1 + 36, by1 - 6), (34, 152, 204), -1)
cv2.rectangle(pos_frame, (x2 - 36, y1 + 6), (x2 - 6, by1 - 6), (34, 152, 204), -1)
# 半透明正文底（模拟亮沙地 + Tab 小地图叠加透底，max_ch 介于 52~62）
pos_frame[by1:by2, x1:x2] = (39, 48, 56)
pos_frame[by1:by2, x1 + 40:x1 + 180] = (41, 52, 62)

pil_p = Image.fromarray(cv2.cvtColor(pos_frame, cv2.COLOR_BGR2RGB))
draw_p = ImageDraw.Draw(pil_p)
draw_p.text((x1 + 126, y1 + 3), '缠结 灌木丛', font=font_title, fill=(255, 255, 119))
draw_p.text((x1 + 136, y1 + 25), '鲜活根须', font=font_title, fill=(255, 255, 119))
card_lines = [
    ('由神圣动物守卫', (136, 136, 255)),
    ('额外生成 3 只稀有 3 阶神圣动物', (218, 162, 62)),
    ('遭遇战完成时释放的荒林鬼灵提高 66%', (136, 136, 255)),
    ('神圣动物提供的经验值提高 160%', (136, 136, 255)),
    ('3 阶神圣动物掉落 4 个额外通货物品', (219, 135, 42)),
]
for idx, (txt, col) in enumerate(card_lines):
    draw_p.text((x1 + 24, by1 + 6 + idx * 22), txt, font=font_body, fill=col)
pos_frame = cv2.cvtColor(np.array(pil_p), cv2.COLOR_RGB2BGR)

chaos_x, chaos_y = 873, 294
scour_x, scour_y = 932, 296
cv2.rectangle(pos_frame, (chaos_x - 5, chaos_y - 5), (chaos_x + 41, chaos_y + 40), (14, 16, 18), -1)
paste_rgba(pos_frame, icon_map['chaos'], chaos_x, chaos_y, 35)
cv2.rectangle(pos_frame, (scour_x - 5, scour_y - 5), (scour_x + 40, scour_y + 39), (14, 16, 18), -1)
paste_rgba(pos_frame, icon_map['scouring'], scour_x, scour_y, 33)

chaos_anchor = (chaos_x + 18, chaos_y + 17)
engine = v.get_ocr_engine()

# 4a. 光标悬停在混沌石上（全窗 + 首帧 initial_anchor_roi）：必须锁定上方庄园卡而非下方混沌石 Tooltip
obs_full = v.analyze_mechanic_frame(pos_frame, anchor=chaos_anchor, engine=engine)
assert obs_full['found'] is True and obs_full['rarity'] == 'rare' and obs_full['unidentified'] is False, obs_full
assert abs(obs_full['cardRegion']['y'] - y1) <= 12 and abs(obs_full['cardRegion']['height'] - (hh + bh)) <= 16, obs_full['cardRegion']
assert set(obs_full['currencyKeys']) >= {'chaos', 'scouring'}, obs_full['currencyKeys']
assert len(obs_full['affixLines']) == 4, obs_full['affixLines']

init_roi = r._compute_initial_anchor_roi(chaos_anchor, W, H)
assert init_roi is not None
rx, ry, rw, rh = init_roi
obs_roi = v.analyze_mechanic_frame(
    pos_frame[ry:ry+rh, rx:rx+rw],
    anchor=chaos_anchor,
    engine=engine,
    roi_offset=(rx, ry),
    full_frame_size=(W, H),
)
assert obs_roi['found'] is True and obs_roi['rarity'] == 'rare' and obs_roi['unidentified'] is False, obs_roi
assert set(obs_roi['currencyKeys']) >= {'chaos', 'scouring'}, obs_roi['currencyKeys']
assert len(obs_roi['affixLines']) == 4, obs_roi['affixLines']

# 4b. 无锚点全图扫描 + watchable 轻感知同样精准检出
obs_no_anchor = v.analyze_mechanic_frame(pos_frame, anchor=None, engine=engine)
assert obs_no_anchor['found'] is True and obs_no_anchor['rarity'] == 'rare', obs_no_anchor
assert set(obs_no_anchor['currencyKeys']) >= {'chaos', 'scouring'}, obs_no_anchor['currencyKeys']
watch = v.detect_watchable_mechanic_cards(pos_frame, max_cards=2)
assert len(watch) == 1 and watch[0]['rarity'] == 'rare' and set(watch[0]['currencyKeys']) >= {'chaos', 'scouring'}, watch

print(json.dumps({'ok': True}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 60000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('回归(审查P1/P2)：光标停在双行标题栏上半部不串卡且命中快路径 + 透底卡片叠加条状战斗光效不截顶', () => {
  const pyCheck = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/scripts'))})
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
import map_mechanic_vision as v
import map_mechanic_roller as r

font_t = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 18)
font_b = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 15)

def draw_rare_card(canvas, x1, y1, cw=350, hh=52, bh=128, body_bg=(14, 14, 16), lines=None):
    x2, by1, by2 = x1 + cw, y1 + hh, y1 + hh + bh
    canvas[y1:by1, x1:x2] = (20, 38, 60)
    cv2.rectangle(canvas, (x1, y1), (x2, y1 + 3), (30, 168, 215), -1)
    cv2.rectangle(canvas, (x1, by1 - 3), (x2, by1), (30, 168, 215), -1)
    cv2.rectangle(canvas, (x1 + 6, y1 + 6), (x1 + 36, by1 - 6), (36, 155, 208), -1)
    cv2.rectangle(canvas, (x2 - 36, y1 + 6), (x2 - 6, by1 - 6), (36, 155, 208), -1)
    canvas[by1:by2, x1:x2] = body_bg
    pil = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
    d = ImageDraw.Draw(pil)
    d.text((x1 + 120, y1 + 4), '缠结 灌木丛', font=font_t, fill=(255, 255, 119))
    d.text((x1 + 130, y1 + 27), '鲜活根须', font=font_t, fill=(255, 255, 119))
    lines = lines or [
        '由神圣动物守卫',
        '遭遇战完成时释放的荒林鬼灵提高 66%',
        '神圣动物提供的经验值提高 160%',
        '神圣动物掉落的命能数量提高 95%',
    ]
    for i, ln in enumerate(lines):
        d.text((x1 + 18, by1 + 10 + i * 26), ln, font=font_b, fill=(136, 136, 255))
    return cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)

# 1. P1a：上下双卡（同词条 & 上长下短非对称双卡），光标停在下卡双行标题栏上半部必须锁定下卡绝不串卡
dual = np.full((1080, 1920, 3), (42, 66, 98), dtype=np.uint8)
dual = draw_rare_card(dual, 780, 100)
dual = draw_rare_card(dual, 780, 430)
for ay in (438, 452, 415):
    loc_full = v.locate_mechanic_card(dual, anchor=(950, ay))
    assert loc_full is not None and abs(loc_full['cardRegion']['y'] - 430) <= 8, (ay, loc_full)
    roi = r._compute_initial_anchor_roi((950, ay), 1920, 1080)
    assert roi is not None
    ox, oy, rw, rh = roi
    loc_roi = v.locate_mechanic_card(dual[oy:oy+rh, ox:ox+rw], anchor=(950, ay), roi_offset=(ox, oy), full_frame_size=(1920, 1080))
    assert loc_roi is not None and abs(loc_roi['cardRegion']['y'] - 430) <= 8, (ay, loc_roi)

dual_asym = np.full((1080, 1920, 3), (42, 66, 98), dtype=np.uint8)
dual_asym = draw_rare_card(dual_asym, 780, 80, bh=168, lines=[
    '由神圣动物守卫',
    '神圣动物生成率提高 103%',
    '遭遇战完成时释放的荒林鬼灵提高 78%',
    '神圣动物提供的经验值提高 160%',
    '神圣动物掉落的命能数量提高 95%',
    '额外生成 3 只稀有 3 阶神圣动物',
])
dual_asym = draw_rare_card(dual_asym, 780, 430, bh=80, lines=['由神圣动物守卫', '神圣动物生成率提高 85%'])
for ay in (438, 452):
    loc_asym = v.locate_mechanic_card(dual_asym, anchor=(950, ay))
    assert loc_asym is not None and abs(loc_asym['cardRegion']['y'] - 430) <= 8, (ay, loc_asym)

# 2. P1b：单卡光标停在双行标题栏上半部时必须走 fast path（绝不回退全帧 _card_foreground_mask 扫描）
single = np.full((1080, 1920, 3), (42, 66, 98), dtype=np.uint8)
single = draw_rare_card(single, 780, 430)
orig_fg = v._card_foreground_mask
seen_shapes = []
def spy_fg(img_bgr, *args, **kwargs):
    seen_shapes.append(img_bgr.shape[:2])
    return orig_fg(img_bgr, *args, **kwargs)
v._card_foreground_mask = spy_fg
try:
    for ay in (438, 452):
        seen_shapes.clear()
        loc_s = v.locate_mechanic_card(single, anchor=(950, ay))
        assert loc_s is not None and abs(loc_s['cardRegion']['y'] - 430) <= 8, (ay, loc_s)
        assert seen_shapes and all(sh[0] * sh[1] < 1920 * 1080 * 0.25 for sh in seen_shapes), (
            f'光标在双行标题栏上半部(ay={ay})不应回退全图慢扫描: {seen_shapes}'
        )
finally:
    v._card_foreground_mask = orig_fg

# 3. P2：透底卡片(max_ch=54)叠加周期条状强光战斗特效时必须完整框出标题栏与全部正文，不得截顶
fx = np.full((1080, 1920, 3), (45, 78, 125), dtype=np.uint8)
fx = draw_rare_card(fx, 755, 240, cw=390, hh=54, bh=145, body_bg=(40, 48, 54))
for sx in range(755, 1145, 29):
    fx[294:439, sx:min(1145, sx + 15)] = (72, 92, 115)
pil_f = Image.fromarray(cv2.cvtColor(fx, cv2.COLOR_BGR2RGB))
df = ImageDraw.Draw(pil_f)
for i, ln in enumerate([
    '由神圣动物守卫',
    '遭遇战完成时释放的荒林鬼灵提高 66%',
    '神圣动物提供的经验值提高 160%',
    '神圣动物掉落的命能数量提高 95%',
]):
    df.text((755 + 18, 294 + 12 + i * 28), ln, font=font_b, fill=(136, 136, 255))
fx = cv2.cvtColor(np.array(pil_f), cv2.COLOR_RGB2BGR)
loc_fx = v.locate_mechanic_card(fx, anchor=(950, 360))
assert loc_fx is not None and loc_fx['rarity'] == 'rare', loc_fx
assert abs(loc_fx['cardRegion']['y'] - 240) <= 10 and loc_fx['cardRegion']['height'] >= 180, (
    f'透底条状强光卡片不得截顶: {loc_fx["cardRegion"]}'
)

print(json.dumps({'ok': True}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 60000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('工单 7EE99555 回归：修复 currency_dx_jump 容差矛盾与脆弱 len(tray_items) 键，同时严守防误点安全底线', () => {
  const pyCheck = `
import json, sys, threading
import numpy as np
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/scripts'))})
import map_mechanic_roller as mmr

W, H = 1920, 1080
icon_h = 38
cr1 = {'x': 760, 'y': 300, 'width': 400, 'height': 200}  # card_cx=960, card_b=500
cr2_wide = {'x': 760, 'y': 260, 'width': 480, 'height': 240}  # card_cx=1000 (+40px), card_b=500
cr3_shifted_down = {'x': 760, 'y': 290, 'width': 480, 'height': 240}  # card_b=530 (+30px, 角色位移)
slot_key = ('chaos', 'rare')
locked_dx = {slot_key: 930.0 - 960.0}

# 1. 图标绝对坐标纹丝未动 (930, 535)，仅卡片框右扩使 card_cx 偏移 +40px（在 card_cx_jump 96px 内）-> 必须放行，不再误杀 currency_dx_jump
target_fixed = {
    'center': {'x': 930, 'y': 535},
    'region': {'x': 911, 'y': 516, 'width': 38, 'height': 38},
    'iconSize': 38,
    'confidence': 0.92,
}
ok_fixed, reason_fixed = mmr._validate_currency_click_target(
    target_fixed, cr2_wide, win_w=W, win_h=H,
    currency_key='chaos', tray_count=2, slot_key=slot_key,
    locked_icon_size=38, locked_card_cx=960.0, locked_currency_dx=locked_dx,
    locked_slot_x=930.0, locked_slot_verified=False,
    locked_tray_dy=35.0, locked_card_bottom=500.0, locked_tray_y=535.0,
)
assert ok_fixed and reason_fixed == 'ok', (ok_fixed, reason_fixed)

# 1b. 通过微块复验回到锁定坐标 (930, 535) 时同样放行
ok_ver, reason_ver = mmr._validate_currency_click_target(
    target_fixed, cr2_wide, win_w=W, win_h=H,
    currency_key='chaos', tray_count=2, slot_key=slot_key,
    locked_icon_size=38, locked_card_cx=960.0, locked_currency_dx=locked_dx,
    locked_slot_x=930.0, locked_slot_verified=True,
    locked_tray_dy=35.0, locked_card_bottom=500.0, locked_tray_y=535.0,
)
assert ok_ver and reason_ver == 'ok', (ok_ver, reason_ver)

# 2. 安全底线反例 A：图标自身真实跳变 +45px（即使 card_cx 也恰好右偏 +40px 令 cur_dx 看似未变！）-> 必须严格拦截 currency_dx_jump
target_real_jump = {
    'center': {'x': 975, 'y': 535},
    'region': {'x': 956, 'y': 516, 'width': 38, 'height': 38},
    'iconSize': 38,
    'confidence': 0.90,
}
ok_jump, reason_jump = mmr._validate_currency_click_target(
    target_real_jump, cr2_wide, win_w=W, win_h=H,
    currency_key='chaos', tray_count=2, slot_key=slot_key,
    locked_icon_size=38, locked_card_cx=960.0, locked_currency_dx=locked_dx,
    locked_slot_x=930.0, locked_slot_verified=False,
    locked_tray_dy=35.0, locked_card_bottom=500.0, locked_tray_y=535.0,
)
assert (not ok_jump) and reason_jump == 'currency_dx_jump', (ok_jump, reason_jump)

# 3. 安全底线反例 B：角色移动导致卡片底边漂移 +30px（bottom_stable=False）且相对 dx 偏 40px -> 必须严格拦截 currency_dx_jump
target_moved = {
    'center': {'x': 930, 'y': 565},
    'region': {'x': 911, 'y': 546, 'width': 38, 'height': 38},
    'iconSize': 38,
    'confidence': 0.90,
}
ok_moved, reason_moved = mmr._validate_currency_click_target(
    target_moved, cr3_shifted_down, win_w=W, win_h=H,
    currency_key='chaos', tray_count=2, slot_key=slot_key,
    locked_icon_size=38, locked_card_cx=960.0, locked_currency_dx=locked_dx,
    locked_slot_x=930.0, locked_slot_verified=False,
    locked_tray_dy=35.0, locked_card_bottom=500.0, locked_tray_y=535.0,
)
assert (not ok_moved) and reason_moved == 'currency_dx_jump', (ok_moved, reason_moved)

# 4. 安全底线反例 C：点击落入卡片正文（误开启地图玩法）依然严格拦截 click_inside_card_body
target_body = {
    'center': {'x': 930, 'y': 470},
    'region': {'x': 911, 'y': 451, 'width': 38, 'height': 38},
    'iconSize': 38,
    'confidence': 0.92,
}
ok_body, reason_body = mmr._validate_currency_click_target(
    target_body, cr2_wide, win_w=W, win_h=H,
    currency_key='chaos', tray_count=2, slot_key=slot_key,
    locked_icon_size=38, locked_card_cx=960.0, locked_currency_dx=locked_dx,
    locked_slot_x=930.0, locked_slot_verified=False,
    locked_tray_dy=35.0, locked_card_bottom=500.0, locked_tray_y=535.0,
)
assert (not ok_body) and reason_body == 'click_inside_card_body', (ok_body, reason_body)

# 5. 端到端会话回归（A：局部漏检改变 len(tray_items) 4->2 + card_cx 右偏 +40px 且图标未动 -> 稳定洗出目标不误杀；
#                   B：真实图标跳变 +55px 且原位微块复验失败 -> 安全拦截停机并报 currency_dx_jump）
def make_obs(cr, currencies, affixes):
    return {
        'found': True,
        'rarity': 'rare',
        'unidentified': False,
        'corrupted': False,
        'detectedLanguage': 'zh',
        'titleLines': ['原始根须'],
        'guardLines': [],
        'statusLines': [],
        'affixLines': affixes,
        'affixLineItems': [{'text': a, 'region': {'x': cr['x'] + 20, 'y': cr['y'] + 60, 'width': 200, 'height': 24}} for a in affixes],
        'cardRegion': dict(cr),
        'bodyRegion': {'x': cr['x'], 'y': cr['y'] + 40, 'width': cr['width'], 'height': cr['height'] - 40},
        'trayRegion': {'x': cr['x'], 'y': cr['y'] + cr['height'], 'width': cr['width'], 'height': 70},
        'currencies': currencies,
        'currencyKeys': [c['key'] for c in currencies],
        'metrics': {'locateMs': 1.0, 'iconsMs': 1.0, 'ocrMs': 1.0, 'totalMs': 3.0},
    }

def c_item(key, name, x, y=535, conf=0.93):
    return {'key': key, 'name': name, 'confidence': conf, 'iconSize': 38, 'center': {'x': x, 'y': y}, 'region': {'x': x - 19, 'y': y - 19, 'width': 38, 'height': 38}}

bounds = {'left': 0, 'top': 0, 'right': W, 'bottom': H}
dummy_frame = np.zeros((H, W, 3), dtype=np.uint8)
preset = {
    'strategy': 'chaos',
    'targetGroups': [{'id': 'g1', 'name': '目标', 'enabled': True, 'matchMode': 'any', 'rules': [{'enabled': True, 'keyword': '掉落额外通货', 'operator': 'none', 'value': 0}]}],
    'blacklist': [],
}
orig_analyze = mmr.analyze_mechanic_frame

# 5A: 第 1 轮 4 个通货，第 2 轮漏检只剩 2 个通货且卡片右偏 +40px，第 3 轮洗出目标
frames_5a = [
    make_obs(cr1, [c_item('scouring', '重铸石', 880), c_item('chaos', '混沌石', 930), c_item('exalted', '崇高石', 980), c_item('vaal', '瓦尔宝珠', 1030)], ['物品数量提高 10%']),
    make_obs(cr2_wide, [c_item('scouring', '重铸石', 880), c_item('chaos', '混沌石', 930)], ['物品数量提高 20%']),
    make_obs(cr2_wide, [c_item('chaos', '混沌石', 930)], ['掉落额外通货']),
]
idx_5a = {'i': 0}
clicks_5a = []
events_5a = []
def fake_analyze_5a(frame, **kw):
    i = min(len(clicks_5a), len(frames_5a) - 1)
    idx_5a['i'] += 1
    return frames_5a[i]

mmr.analyze_mechanic_frame = fake_analyze_5a
try:
    sess_a = mmr.MapMechanicRollerSession(
        {'preset': preset, 'maxOperations': 10, 'afterClickDelayMs': 0, 'stopOnMouseMove': False, 'playSoundOnStop': False, 'operation_delay_ms': 0, 'matchSteadyVerifyMs': 0, 'inFlightRttGuardMs': 0},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: events_5a.append((ev, kw)),
        foreground_reader=lambda: (True, '流放之路', 'game-foreground', 'PathOfExile_x64Tencent.exe', bounds),
        poe2_checker=lambda: (False, ''),
        frame_capturer=lambda rect, grabber=None: dummy_frame[:rect['height'], :rect['width']].copy(),
        cursor_getter=lambda: (930, 535),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: clicks_5a.append((h, r)) or True,
    )
    sess_a._interruptible_sleep = lambda _s: (True, None, None)
    sess_a._verify_target_still_present_before_click = lambda **kw: True
    res_a = sess_a.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze

assert res_a['stopCode'] == 'matched' and res_a['operations'] == 2, res_a

# 5B: 第 1 轮锁定 chaos(930, 535)，第 2+ 轮识别真实跳偏到 (985, 535) 且原位微块复验返回 False -> 必须拦截并报 currency_dx_jump
frames_5b = [
    make_obs(cr1, [c_item('scouring', '重铸石', 880), c_item('chaos', '混沌石', 930), c_item('exalted', '崇高石', 980), c_item('vaal', '瓦尔宝珠', 1030)], ['物品数量提高 10%']),
    make_obs(cr1, [c_item('scouring', '重铸石', 880), c_item('chaos', '混沌石', 985)], ['物品数量提高 20%']),
    make_obs(cr1, [c_item('scouring', '重铸石', 880), c_item('chaos', '混沌石', 985)], ['物品数量提高 20%']),
    make_obs(cr1, [c_item('scouring', '重铸石', 880), c_item('chaos', '混沌石', 985)], ['物品数量提高 20%']),
]
idx_5b = {'i': 0}
clicks_5b = []
def fake_analyze_5b(frame, **kw):
    i = min(idx_5b['i'], len(frames_5b) - 1)
    idx_5b['i'] += 1
    return frames_5b[i]

mmr.analyze_mechanic_frame = fake_analyze_5b
try:
    sess_b = mmr.MapMechanicRollerSession(
        {'preset': preset, 'maxOperations': 10, 'afterClickDelayMs': 0, 'stopOnMouseMove': False, 'playSoundOnStop': False, 'operation_delay_ms': 0, 'matchSteadyVerifyMs': 0, 'inFlightRttGuardMs': 0},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, '流放之路', 'game-foreground', 'PathOfExile_x64Tencent.exe', bounds),
        poe2_checker=lambda: (False, ''),
        frame_capturer=lambda rect, grabber=None: dummy_frame[:rect['height'], :rect['width']].copy(),
        cursor_getter=lambda: (930, 535),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: clicks_5b.append((h, r)) or True,
    )
    sess_b._interruptible_sleep = lambda _s: (True, None, None)
    sess_b._verify_target_still_present_before_click = lambda **kw: sess_b.operations == 0
    res_b = sess_b.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze

assert res_b['stopCode'] == 'card_lost' and 'currency_dx_jump' in str(res_b.get('reason') or ''), res_b
assert res_b['operations'] == 1 and len(clicks_5b) == 1, (res_b, clicks_5b)

print(json.dumps({'ok': True}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 60000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('Item 521 盲审回归(F2 & F3)：蓝卡 5↔4 槽与黄卡 4↔3 槽居中平移正常洗出 + 复验失败窗口与容差收紧绝不盲点覆写', () => {
  const pyCheck = `
import json, sys, threading
import numpy as np
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/scripts'))})
import map_mechanic_roller as mmr

W, H = 1920, 1080
bounds = {'left': 0, 'top': 0, 'right': W, 'bottom': H}
dummy_frame = np.zeros((H, W, 3), dtype=np.uint8)

def make_obs(cr, currencies, affixes, rarity='rare'):
    return {
        'found': True,
        'rarity': rarity,
        'unidentified': False,
        'corrupted': False,
        'detectedLanguage': 'zh',
        'titleLines': ['原始根须'],
        'guardLines': [],
        'statusLines': [],
        'affixLines': affixes,
        'affixLineItems': [{'text': a, 'region': {'x': cr['x'] + 20, 'y': cr['y'] + 60, 'width': 200, 'height': 24}} for a in affixes],
        'cardRegion': dict(cr),
        'bodyRegion': {'x': cr['x'], 'y': cr['y'] + 40, 'width': cr['width'], 'height': cr['height'] - 40},
        'trayRegion': {'x': cr['x'], 'y': cr['y'] + cr['height'], 'width': cr['width'], 'height': 70},
        'currencies': currencies,
        'currencyKeys': [c['key'] for c in currencies],
        'metrics': {'locateMs': 1.0, 'iconsMs': 1.0, 'ocrMs': 1.0, 'totalMs': 3.0},
    }

def c_item(key, name, x, y=397, conf=0.96, sz=38):
    return {'key': key, 'name': name, 'confidence': conf, 'iconSize': sz, 'center': {'x': x, 'y': y}, 'region': {'x': x - sz // 2, 'y': y - sz // 2, 'width': sz, 'height': sz}}

# --- 1. F3 单元测试：未复验容差不得比已复验更宽，且 locked_slot_reverify_failed=True 必拦截 ---
cr_base = {'x': 758, 'y': 179, 'width': 372, 'height': 194}  # cx=944, bottom=373
cr_shift45 = {'x': 758, 'y': 179, 'width': 462, 'height': 194}  # cx=989 (+45px), bottom=373
s_key = ('chaos', 'rare', 2)
dx_map = {s_key: 921.0 - 944.0}
target_drift10 = c_item('chaos', '混沌石', 931, 397)  # drift = +10px (> 6.84px 未复验阈值)
ok_unver10, r_unver10 = mmr._validate_currency_click_target(
    target_drift10, cr_shift45, win_w=W, win_h=H,
    currency_key='chaos', tray_count=2, slot_key=s_key,
    locked_icon_size=38, locked_card_cx=944.0, locked_currency_dx=dx_map,
    locked_slot_x=921.0, locked_slot_verified=False, locked_slot_reverify_failed=False,
    locked_tray_dy=24.0, locked_card_bottom=373.0, locked_tray_y=397.0,
)
assert (not ok_unver10) and r_unver10 == 'currency_dx_jump', (ok_unver10, r_unver10)

target_drift2 = c_item('chaos', '混沌石', 923, 397)
ok_revfail, r_revfail = mmr._validate_currency_click_target(
    target_drift2, cr_shift45, win_w=W, win_h=H,
    currency_key='chaos', tray_count=2, slot_key=s_key,
    locked_icon_size=38, locked_card_cx=944.0, locked_currency_dx=dx_map,
    locked_slot_x=921.0, locked_slot_verified=False, locked_slot_reverify_failed=True,
    locked_tray_dy=24.0, locked_card_bottom=373.0, locked_tray_y=397.0,
)
assert (not ok_revfail) and r_revfail == 'currency_dx_jump', (ok_revfail, r_revfail)

# --- 2. F2 回归 A：魔法蓝卡 5槽->4槽->5槽（增幅石显隐，alt 居中平移 818->850->818 + card_cx -4px）必须正常洗出 matched ---
cr_m1 = {'x': 758, 'y': 179, 'width': 372, 'height': 194}  # cx=944, bottom=373
cr_m2 = {'x': 754, 'y': 157, 'width': 372, 'height': 216}  # cx=940 (-4px), bottom=373
magic_preset = {
    'strategy': 'alteration',
    'smartAugment': False,
    'targetGroups': [{'id': 'g1', 'name': '目标', 'enabled': True, 'matchMode': 'any', 'rules': [{'enabled': True, 'keyword': '额外生成 3 只稀有 3 阶神圣动物', 'operator': 'none', 'value': 0}]}],
    'blacklist': [],
}
frames_f2a = [
    make_obs(cr_m1, [c_item('alteration', '改造石', 818), c_item('augmentation', '增幅石', 881), c_item('regal', '富豪石', 944), c_item('scouring', '重铸石', 1007), c_item('vaal', '瓦尔宝珠', 1070)], ['物品数量提高 10%'], rarity='magic'),
    make_obs(cr_m2, [c_item('alteration', '改造石', 850), c_item('regal', '富豪石', 913), c_item('scouring', '重铸石', 976), c_item('vaal', '瓦尔宝珠', 1039)], ['物品数量提高 15%', '怪物群规模提高 12%'], rarity='magic'),
    make_obs(cr_m1, [c_item('alteration', '改造石', 818), c_item('augmentation', '增幅石', 881), c_item('regal', '富豪石', 944), c_item('scouring', '重铸石', 1007), c_item('vaal', '瓦尔宝珠', 1070)], ['物品数量提高 20%'], rarity='magic'),
    make_obs(cr_m2, [c_item('alteration', '改造石', 850), c_item('regal', '富豪石', 913), c_item('scouring', '重铸石', 976), c_item('vaal', '瓦尔宝珠', 1039)], ['额外生成 3 只稀有 3 阶神圣动物'], rarity='magic'),
]
state_f2a = {'i': 0, 'cur_x': 818, 'clicks': []}
orig_analyze = mmr.analyze_mechanic_frame
def fake_analyze_f2a(frame, **kw):
    idx = min(len(state_f2a['clicks']), len(frames_f2a) - 1)
    state_f2a['i'] += 1
    obs = frames_f2a[idx]
    state_f2a['cur_x'] = obs['currencies'][0]['center']['x']
    return obs

mmr.analyze_mechanic_frame = fake_analyze_f2a
try:
    cursor_pos = {'p': (818, 397)}
    def set_cur(x, y):
        cursor_pos['p'] = (x, y)
        return True
    sess_f2a = mmr.MapMechanicRollerSession(
        {'preset': magic_preset, 'maxOperations': 10, 'afterClickDelayMs': 0, 'stopOnMouseMove': False, 'playSoundOnStop': False, 'operation_delay_ms': 0, 'matchSteadyVerifyMs': 0, 'inFlightRttGuardMs': 0},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, '流放之路', 'game-foreground', 'PathOfExile_x64Tencent.exe', bounds),
        poe2_checker=lambda: (False, ''),
        frame_capturer=lambda rect, grabber=None: dummy_frame[:rect['height'], :rect['width']].copy(),
        cursor_getter=lambda: cursor_pos['p'],
        cursor_setter=set_cur,
        click_sender=lambda h, r: state_f2a['clicks'].append(cursor_pos['p']) or True,
    )
    sess_f2a._interruptible_sleep = lambda _s: (True, None, None)
    # 模拟真实微块复验：仅当复验坐标处于本帧真实通货 ±12px 内才返回 True
    sess_f2a._verify_target_still_present_before_click = lambda **kw: abs(int(kw['click_abs_x']) - state_f2a['cur_x']) <= 12
    res_f2a = sess_f2a.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze

assert res_f2a['stopCode'] == 'matched' and res_f2a['operations'] == 3, (res_f2a, state_f2a)
assert state_f2a['clicks'] == [(818, 397), (850, 397), (818, 397)], state_f2a['clicks']

# --- 3. F2 回归 B：稀有黄卡 4槽->3槽（崇高石消失，chaos 居中右移 850->882 + card_cx -4px）必须正常洗出 matched ---
rare_preset = {
    'strategy': 'chaos',
    'targetGroups': [{'id': 'g1', 'name': '目标', 'enabled': True, 'matchMode': 'any', 'rules': [{'enabled': True, 'keyword': '掉落额外通货', 'operator': 'none', 'value': 0}]}],
    'blacklist': [],
}
frames_f2b = [
    make_obs(cr_m1, [c_item('scouring', '重铸石', 787), c_item('chaos', '混沌石', 850), c_item('exalted', '崇高石', 913), c_item('vaal', '瓦尔宝珠', 976)], ['物品数量提高 10%'], rarity='rare'),
    make_obs(cr_m2, [c_item('scouring', '重铸石', 819), c_item('chaos', '混沌石', 882), c_item('vaal', '瓦尔宝珠', 945)], ['物品数量提高 20%'], rarity='rare'),
    make_obs(cr_m2, [c_item('scouring', '重铸石', 819), c_item('chaos', '混沌石', 882), c_item('vaal', '瓦尔宝珠', 945)], ['掉落额外通货'], rarity='rare'),
]
state_f2b = {'i': 0, 'cur_x': 850, 'clicks': []}
def fake_analyze_f2b(frame, **kw):
    idx = min(len(state_f2b['clicks']), len(frames_f2b) - 1)
    state_f2b['i'] += 1
    obs = frames_f2b[idx]
    state_f2b['cur_x'] = next(c['center']['x'] for c in obs['currencies'] if c['key'] == 'chaos')
    return obs

mmr.analyze_mechanic_frame = fake_analyze_f2b
try:
    cursor_pos_b = {'p': (850, 397)}
    def set_cur_b(x, y):
        cursor_pos_b['p'] = (x, y)
        return True
    sess_f2b = mmr.MapMechanicRollerSession(
        {'preset': rare_preset, 'maxOperations': 10, 'afterClickDelayMs': 0, 'stopOnMouseMove': False, 'playSoundOnStop': False, 'operation_delay_ms': 0, 'matchSteadyVerifyMs': 0, 'inFlightRttGuardMs': 0},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, '流放之路', 'game-foreground', 'PathOfExile_x64Tencent.exe', bounds),
        poe2_checker=lambda: (False, ''),
        frame_capturer=lambda rect, grabber=None: dummy_frame[:rect['height'], :rect['width']].copy(),
        cursor_getter=lambda: cursor_pos_b['p'],
        cursor_setter=set_cur_b,
        click_sender=lambda h, r: state_f2b['clicks'].append(cursor_pos_b['p']) or True,
    )
    sess_f2b._interruptible_sleep = lambda _s: (True, None, None)
    sess_f2b._verify_target_still_present_before_click = lambda **kw: abs(int(kw['click_abs_x']) - state_f2b['cur_x']) <= 12
    res_f2b = sess_f2b.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze

assert res_f2b['stopCode'] == 'matched' and res_f2b['operations'] == 2, (res_f2b, state_f2b)
assert state_f2b['clicks'] == [(850, 397), (882, 397)], state_f2b['clicks']

# --- 4. F3 端到端反例 A：drift=10px (921->931)、card_cx +45px、frame_age_ms < 60ms 且实时微块复验返回 False -> 必拦不点击、不覆写锁点 ---
frames_f3a = [
    make_obs(cr_base, [c_item('chaos', '混沌石', 921), c_item('scouring', '重铸石', 984)], ['物品数量提高 10%'], rarity='rare'),
    make_obs(cr_shift45, [c_item('chaos', '混沌石', 931), c_item('scouring', '重铸石', 994)], ['物品数量提高 20%'], rarity='rare'),
    make_obs(cr_shift45, [c_item('chaos', '混沌石', 931), c_item('scouring', '重铸石', 994)], ['物品数量提高 20%'], rarity='rare'),
    make_obs(cr_shift45, [c_item('chaos', '混沌石', 931), c_item('scouring', '重铸石', 994)], ['物品数量提高 20%'], rarity='rare'),
]
state_f3a = {'i': 0, 'clicks': [], 'reverify_xs': []}
def fake_analyze_f3a(frame, **kw):
    idx = min(state_f3a['i'], len(frames_f3a) - 1)
    state_f3a['i'] += 1
    return frames_f3a[idx]

mmr.analyze_mechanic_frame = fake_analyze_f3a
try:
    cursor_pos_3a = {'p': (921, 397)}
    def set_cur_3a(x, y):
        cursor_pos_3a['p'] = (x, y)
        return True
    sess_f3a = mmr.MapMechanicRollerSession(
        {'preset': rare_preset, 'maxOperations': 10, 'afterClickDelayMs': 0, 'stopOnMouseMove': False, 'playSoundOnStop': False, 'operation_delay_ms': 0, 'matchSteadyVerifyMs': 0, 'inFlightRttGuardMs': 0},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, '流放之路', 'game-foreground', 'PathOfExile_x64Tencent.exe', bounds),
        poe2_checker=lambda: (False, ''),
        frame_capturer=lambda rect, grabber=None: dummy_frame[:rect['height'], :rect['width']].copy(),
        cursor_getter=lambda: cursor_pos_3a['p'],
        cursor_setter=set_cur_3a,
        click_sender=lambda h, r: state_f3a['clicks'].append(cursor_pos_3a['p']) or True,
    )
    sess_f3a._interruptible_sleep = lambda _s: (True, None, None)
    def fake_reverify_3a(**kw):
        if sess_f3a.operations == 0:
            return True
        state_f3a['reverify_xs'].append(int(kw['click_abs_x']))
        return False
    sess_f3a._verify_target_still_present_before_click = fake_reverify_3a
    res_f3a = sess_f3a.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze

assert res_f3a['stopCode'] == 'card_lost' and res_f3a['operations'] == 1, (res_f3a, state_f3a)
assert state_f3a['clicks'] == [(921, 397)], f'F3 复验失败时绝不可盲点 (931,397): {state_f3a["clicks"]}'
assert state_f3a['reverify_xs'] == [921, 921, 921], f'F3 绝不可覆写锁点 921: {state_f3a["reverify_xs"]}'

# --- 5. F3 端到端反例 B（加码）：drift=20px (921->941, 超出 16px 复验窗) + card_cx +20px (cur_dx==expected_dx) + frame_age_ms<60ms + 复验失败 -> 硬约束 #2 必拦不盲点 ---
cr_shift20 = {'x': 778, 'y': 179, 'width': 372, 'height': 194}  # cx=964 (+20px)
frames_f3b = [
    make_obs(cr_base, [c_item('chaos', '混沌石', 921), c_item('scouring', '重铸石', 984)], ['物品数量提高 10%'], rarity='rare'),
    make_obs(cr_shift20, [c_item('chaos', '混沌石', 941), c_item('scouring', '重铸石', 1004)], ['物品数量提高 20%'], rarity='rare'),
    make_obs(cr_shift20, [c_item('chaos', '混沌石', 941), c_item('scouring', '重铸石', 1004)], ['物品数量提高 20%'], rarity='rare'),
    make_obs(cr_shift20, [c_item('chaos', '混沌石', 941), c_item('scouring', '重铸石', 1004)], ['物品数量提高 20%'], rarity='rare'),
]
state_f3b = {'i': 0, 'clicks': []}
def fake_analyze_f3b(frame, **kw):
    idx = min(state_f3b['i'], len(frames_f3b) - 1)
    state_f3b['i'] += 1
    return frames_f3b[idx]

mmr.analyze_mechanic_frame = fake_analyze_f3b
try:
    cursor_pos_3b = {'p': (921, 397)}
    def set_cur_3b(x, y):
        cursor_pos_3b['p'] = (x, y)
        return True
    sess_f3b = mmr.MapMechanicRollerSession(
        {'preset': rare_preset, 'maxOperations': 10, 'afterClickDelayMs': 0, 'stopOnMouseMove': False, 'playSoundOnStop': False, 'operation_delay_ms': 0, 'matchSteadyVerifyMs': 0, 'inFlightRttGuardMs': 0},
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: None,
        foreground_reader=lambda: (True, '流放之路', 'game-foreground', 'PathOfExile_x64Tencent.exe', bounds),
        poe2_checker=lambda: (False, ''),
        frame_capturer=lambda rect, grabber=None: dummy_frame[:rect['height'], :rect['width']].copy(),
        cursor_getter=lambda: cursor_pos_3b['p'],
        cursor_setter=set_cur_3b,
        click_sender=lambda h, r: state_f3b['clicks'].append(cursor_pos_3b['p']) or True,
    )
    sess_f3b._interruptible_sleep = lambda _s: (True, None, None)
    sess_f3b._verify_target_still_present_before_click = lambda **kw: sess_f3b.operations == 0
    res_f3b = sess_f3b.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze

assert res_f3b['stopCode'] == 'card_lost' and res_f3b['operations'] == 1, (res_f3b, state_f3b)
assert state_f3b['clicks'] == [(921, 397)], f'F3 加码反例绝不可盲点 (941,397): {state_f3b["clicks"]}'

print(json.dumps({'ok': True}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 60000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('玩法洗词点击通货防误触角色移动时序回归：完整事件顺序、虚拟桌面绝对悬停唤起(F1)、急停失焦防劫持(F2)与上限防卡键(F3)', () => {
  const pyCheck = `
import ctypes, json, math, sys, threading, types
import numpy as np

sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts')}')
import poe_runtime_common as common
import map_mechanic_roller as mmr

EXPECTED_ABS_MOVE_FLAGS = (
    common._MOUSEEVENTF_MOVE
    | common._MOUSEEVENTF_ABSOLUTE
    | common._MOUSEEVENTF_VIRTUALDESK
)

# --- 1. auto 与 manual 各种配置下，悬停/按住/释放后驻留均严守安全底线、尊重保守值且不越安全上限(F3) ---
preset = {
    'strategy': 'chaos',
    'targetGroups': [{'id': 'g1', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '内含额外通货物品', 'operator': 'none', 'value': 0}]}],
    'blacklist': [],
}

s_auto_default = mmr.MapMechanicRollerSession(
    {'preset': preset, 'automation_timing_mode': 'auto', 'operation_delay_ms': 40, 'fixed_timing': {'button_hold_ms': 15, 'release_settle_ms': 10}},
    stop_event=threading.Event(),
)
assert round(s_auto_default.operation_delay_sec * 1000, 1) == 65.0, s_auto_default.operation_delay_sec
assert round(s_auto_default.button_hold_sec * 1000, 1) == 30.0, s_auto_default.button_hold_sec
assert round(s_auto_default.release_settle_sec * 1000, 1) == 50.0, s_auto_default.release_settle_sec

s_auto_aggressive = mmr.MapMechanicRollerSession(
    {
        'preset': preset,
        'automation_timing_mode': 'auto',
        'operation_delay_ms': 0,
        'adaptive_profile': {'stableMoveDelayMs': 8, 'emaCopyMs': 4},
        'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1},
    },
    stop_event=threading.Event(),
)
assert round(s_auto_aggressive.operation_delay_sec * 1000, 1) == 65.0, s_auto_aggressive.operation_delay_sec
assert round(s_auto_aggressive.button_hold_sec * 1000, 1) == 30.0, s_auto_aggressive.button_hold_sec
assert round(s_auto_aggressive.release_settle_sec * 1000, 1) == 50.0, s_auto_aggressive.release_settle_sec

s_manual_aggressive = mmr.MapMechanicRollerSession(
    {
        'preset': preset,
        'automation_timing_mode': 'manual',
        'operation_delay_ms': 5,
        'fixed_timing': {'button_hold_ms': 5, 'release_settle_ms': 2},
    },
    stop_event=threading.Event(),
)
assert round(s_manual_aggressive.operation_delay_sec * 1000, 1) == 36.0
assert round(s_manual_aggressive.button_hold_sec * 1000, 1) == 30.0
assert round(s_manual_aggressive.release_settle_sec * 1000, 1) == 25.0
# 发生移位（>6px）且带避让移鼠时，_resolve_click_timings 自动拉齐至 65/30/50ms
hm_mv, km_mv, dm_mv = s_manual_aggressive._resolve_click_timings(move_dist_px=120.0, will_park=True)
assert round(hm_mv * 1000, 1) == 65.0 and round(km_mv * 1000, 1) == 30.0 and round(dm_mv * 1000, 1) == 50.0
# 未移位（<=6px）且无避让移鼠时允许紧凑下探至 36/30/25ms
hm_st, km_st, dm_st = s_manual_aggressive._resolve_click_timings(move_dist_px=2.0, will_park=False)
assert round(hm_st * 1000, 1) == 36.0 and round(km_st * 1000, 1) == 30.0 and round(dm_st * 1000, 1) == 25.0

s_manual_conservative = mmr.MapMechanicRollerSession(
    {
        'preset': preset,
        'automation_timing_mode': 'manual',
        'operation_delay_ms': 110,
        'fixed_timing': {'button_hold_ms': 42, 'release_settle_ms': 68},
    },
    stop_event=threading.Event(),
)
assert round(s_manual_conservative.operation_delay_sec * 1000, 1) == 110.0
assert round(s_manual_conservative.button_hold_sec * 1000, 1) == 42.0
assert round(s_manual_conservative.release_settle_sec * 1000, 1) == 68.0

# F3: manual 极端超大配置受安全上限钳制（hover<=1000ms, hold<=300ms, dwell<=500ms），避免强杀卡死左键
s_manual_huge = mmr.MapMechanicRollerSession(
    {
        'preset': preset,
        'automation_timing_mode': 'manual',
        'operation_delay_ms': 99999,
        'fixed_timing': {'button_hold_ms': 5000, 'release_settle_ms': 9000},
    },
    stop_event=threading.Event(),
)
assert round(s_manual_huge.operation_delay_sec * 1000, 1) == 1000.0
assert round(s_manual_huge.button_hold_sec * 1000, 1) == 300.0
assert round(s_manual_huge.release_settle_sec * 1000, 1) == 500.0
hh, kh, dh = s_manual_huge._resolve_click_timings(stagnant_streak=3)
assert round(hh * 1000, 1) == 1000.0 and round(kh * 1000, 1) == 300.0 and round(dh * 1000, 1) == 500.0

# --- 1b. F1 虚拟桌面绝对坐标像素中心公式多拓扑 0px 精度验证（1080p / 单 4K / 双 4K / 左侧负坐标副屏） ---
for label, vx, vy, vw, vh in (
    ('1080p', 0, 0, 1920, 1080),
    ('single_4k', 0, 0, 3840, 2160),
    ('dual_4k', 0, 0, 7680, 2160),
    ('left_4k_neg', -3840, 0, 7680, 2160),
):
    for tx in (vx, vx + 1, vx + vw // 4, vx + vw // 2, vx + vw - 2, vx + vw - 1):
        for ty in (vy, vy + 1, vy + vh // 2, vy + vh - 2, vy + vh - 1):
            ax, ay = common.normalize_virtual_desktop_coords(tx, ty, vx, vy, vw, vh)
            assert 0 <= ax <= 65535 and 0 <= ay <= 65535, (label, tx, ty, ax, ay)
            back_x_a = ((ax * vw) >> 16) + vx
            back_y_a = ((ay * vh) >> 16) + vy
            back_x_b = int(round(ax * (vw - 1) / 65535.0)) + vx
            back_y_b = int(round(ay * (vh - 1) / 65535.0)) + vy
            assert back_x_a == tx and back_x_b == tx, (label, tx, ax, back_x_a, back_x_b)
            assert back_y_a == ty and back_y_b == ty, (label, ty, ay, back_y_a, back_y_b)

# --- 2. 端到端走真实 _send_left_click + 虚拟时钟/Win32 API 验证严格事件顺序、SendInput _INPUT 解包与时间下限 ---
# move_to_currency -> hover_nudge(MOVE|ABSOLUTE|VIRTUALDESK) -> hover_settle(>=55ms) -> mouse_down -> click_hold(>=30ms) -> mouse_up -> post_click_dwell(>=45ms) -> park_cursor -> hover_nudge
bounds = {'left': 0, 'top': 0, 'right': 3840, 'bottom': 2160}  # 4K 分辨率实机场景
dummy_frame = np.zeros((2160, 3840, 3), dtype=np.uint8)
cr = {'x': 1540, 'y': 620, 'width': 740, 'height': 380}
chaos_center = {'x': 1860, 'y': 1072}
expected_park = mmr.compute_safe_park_point(cr, bounds)

def run_timeline_case(mode_cfg, *, expect_hover_ms, expect_hold_ms, expect_dwell_ms, vdesk=(0, 0, 3840, 2160)):
    vx, vy, vw, vh = vdesk
    trace = []
    sendinput_records = []
    fake_t = {'now': 100.0}
    cur_pos = {'p': (expected_park[0], expected_park[1])}

    def fake_monotonic():
        return fake_t['now']

    def fake_sleep(sec):
        dt = max(0.0, float(sec))
        fake_t['now'] += dt
        trace.append(('sleep', round(dt * 1000.0, 3)))

    clicked_state = {'done': False}
    class FakeUser32:
        def GetSystemMetrics(self, idx):
            return {
                common.SM_XVIRTUALSCREEN: vx,
                common.SM_YVIRTUALSCREEN: vy,
                common.SM_CXVIRTUALSCREEN: vw,
                common.SM_CYVIRTUALSCREEN: vh,
            }[int(idx)]
        def GetCursorPos(self, p_pt):
            pt = ctypes.cast(p_pt, ctypes.POINTER(ctypes.wintypes.POINT)).contents
            pt.x, pt.y = cur_pos['p']
            return 1
        def SetCursorPos(self, x, y):
            cur_pos['p'] = (int(x), int(y))
            trace.append(('move', (int(x), int(y))))
            return 1
        def SendInput(self, count, p_inputs, cb_size):
            assert int(count) == 1 and int(cb_size) in (28, 40), (count, cb_size)
            inp = ctypes.cast(p_inputs, ctypes.POINTER(common._INPUT)).contents
            assert int(inp.type) == common._INPUT_MOUSE, inp.type
            assert int(inp.union.mi.dwFlags) == EXPECTED_ABS_MOVE_FLAGS, hex(inp.union.mi.dwFlags)
            exp_ax, exp_ay = common.normalize_virtual_desktop_coords(cur_pos['p'][0], cur_pos['p'][1], vx, vy, vw, vh)
            assert int(inp.union.mi.dx) == exp_ax and int(inp.union.mi.dy) == exp_ay, (
                int(inp.union.mi.dx), int(inp.union.mi.dy), exp_ax, exp_ay, cur_pos['p']
            )
            sendinput_records.append((int(inp.union.mi.dwFlags), int(inp.union.mi.dx), int(inp.union.mi.dy)))
            trace.append(('hover_nudge_sendinput', cur_pos['p']))
            return 1
        def mouse_event(self, flags, dx, dy, data, extra):
            if int(flags) == mmr._MOUSEEVENTF_LEFTDOWN:
                trace.append(('mouse_down', cur_pos['p']))
            elif int(flags) == mmr._MOUSEEVENTF_LEFTUP:
                trace.append(('mouse_up', cur_pos['p']))
                clicked_state['done'] = True
            elif int(flags) == EXPECTED_ABS_MOVE_FLAGS:
                trace.append(('hover_nudge_mouse_event', cur_pos['p']))

    fake_api = types.SimpleNamespace(user32=FakeUser32())
    frames = [
        {
            'found': True, 'rarity': 'rare', 'unidentified': False, 'corrupted': False,
            'cardRegion': cr,
            'bodyRegion': {'x': cr['x'] + 20, 'y': cr['y'] + 90, 'width': cr['width'] - 40, 'height': cr['height'] - 110},
            'trayRegion': {'x': cr['x'], 'y': cr['y'] + cr['height'] + 10, 'width': cr['width'], 'height': 140},
            'titleLines': ['Strongbox'], 'guardLines': [], 'statusLines': [],
            'affixLines': ['+12% Increased Quantity'],
            'currencies': [{'key': 'chaos', 'name': '混沌石', 'confidence': 0.96, 'iconSize': 76, 'center': chaos_center, 'region': {'x': chaos_center['x'] - 38, 'y': chaos_center['y'] - 38, 'width': 76, 'height': 76}}],
            'currencyKeys': ['chaos'], 'metrics': {},
        },
        {
            'found': True, 'rarity': 'rare', 'unidentified': False, 'corrupted': False,
            'cardRegion': cr,
            'bodyRegion': {'x': cr['x'] + 20, 'y': cr['y'] + 90, 'width': cr['width'] - 40, 'height': cr['height'] - 110},
            'trayRegion': {'x': cr['x'], 'y': cr['y'] + cr['height'] + 10, 'width': cr['width'], 'height': 140},
            'titleLines': ['Strongbox'], 'guardLines': [], 'statusLines': [],
            'affixLines': ['内含额外通货物品'],
            'currencies': [{'key': 'chaos', 'name': '混沌石', 'confidence': 0.96, 'iconSize': 76, 'center': chaos_center, 'region': {'x': chaos_center['x'] - 38, 'y': chaos_center['y'] - 38, 'width': 76, 'height': 76}}],
            'currencyKeys': ['chaos'], 'metrics': {},
        },
    ]
    def fake_analyze(_f, **kw):
        return frames[1] if clicked_state['done'] else frames[0]

    orig_analyze = mmr.analyze_mechanic_frame
    orig_mmr_api = mmr.get_win32_api
    orig_common_api = common.get_win32_api
    orig_sleep = mmr.time.sleep
    orig_monotonic = mmr.time.monotonic
    mmr.analyze_mechanic_frame = fake_analyze
    mmr.get_win32_api = lambda: fake_api
    common.get_win32_api = lambda: fake_api
    mmr.time.sleep = fake_sleep
    mmr.time.monotonic = fake_monotonic
    try:
        sess = mmr.MapMechanicRollerSession(
            {
                'preset': preset,
                'maxOperations': 5,
                'afterClickDelayMs': 80,
                'matchSteadyVerifyMs': 0,
                'inFlightRttGuardMs': 0,
                'stopOnMouseMove': True,
                'playSoundOnStop': False,
                **mode_cfg,
            },
            stop_event=threading.Event(),
            engine=object(),
            emit_fn=lambda ev, **kw: None,
            foreground_reader=lambda: (True, 'Path of Exile', 'game-foreground', 'PathOfExileSteam.exe', bounds),
            poe2_checker=lambda: (False, ''),
            cursor_getter=lambda: cur_pos['p'],
            frame_capturer=lambda rect, grabber=None: dummy_frame[:rect['height'], :rect['width']].copy(),
        )
        sess._verify_target_still_present_before_click = lambda **kw: True
        sess._interruptible_sleep = lambda _s: (True, None, None)
        res = sess.run_roll()
    finally:
        mmr.analyze_mechanic_frame = orig_analyze
        mmr.get_win32_api = orig_mmr_api
        common.get_win32_api = orig_common_api
        mmr.time.sleep = orig_sleep
        mmr.time.monotonic = orig_monotonic

    assert res['stopCode'] == 'matched' and res['operations'] == 1, res
    assert len(sendinput_records) >= 2, sendinput_records
    # 解析关键事件位置并累计各阶段时长
    i_move_cur = next(i for i, e in enumerate(trace) if e == ('move', (chaos_center['x'], chaos_center['y'])))
    i_nudge_cur = next(i for i in range(i_move_cur + 1, len(trace)) if e_is_nudge(trace[i], (chaos_center['x'], chaos_center['y'])))
    i_down = next(i for i in range(i_nudge_cur + 1, len(trace)) if trace[i] == ('mouse_down', (chaos_center['x'], chaos_center['y'])))
    i_up = next(i for i in range(i_down + 1, len(trace)) if trace[i] == ('mouse_up', (chaos_center['x'], chaos_center['y'])))
    i_park = next(i for i in range(i_up + 1, len(trace)) if trace[i] == ('move', expected_park))
    i_nudge_park = next(i for i in range(i_park + 1, len(trace)) if e_is_nudge(trace[i], expected_park))

    hover_ms = round(sum(e[1] for e in trace[i_nudge_cur + 1 : i_down] if e[0] == 'sleep'), 1)
    hold_ms = round(sum(e[1] for e in trace[i_down + 1 : i_up] if e[0] == 'sleep'), 1)
    dwell_ms = round(sum(e[1] for e in trace[i_up + 1 : i_park] if e[0] == 'sleep'), 1)

    assert i_move_cur < i_nudge_cur < i_down < i_up < i_park < i_nudge_park, trace
    assert hover_ms >= expect_hover_ms - 0.1, f'hover_settle 过短: {hover_ms} < {expect_hover_ms}, trace={trace}'
    assert hold_ms >= expect_hold_ms - 0.1, f'click_hold 过短: {hold_ms} < {expect_hold_ms}, trace={trace}'
    assert dwell_ms >= expect_dwell_ms - 0.1, f'post_click_dwell 过短: {dwell_ms} < {expect_dwell_ms}, trace={trace}'
    return hover_ms, hold_ms, dwell_ms

def e_is_nudge(ev, pt):
    return ev[0] in ('hover_nudge_sendinput', 'hover_nudge_mouse_event') and ev[1] == pt

auto_default_t = run_timeline_case(
    {'automation_timing_mode': 'auto', 'operation_delay_ms': 40, 'fixed_timing': {'button_hold_ms': 15, 'release_settle_ms': 10}},
    expect_hover_ms=65.0, expect_hold_ms=30.0, expect_dwell_ms=50.0, vdesk=(0, 0, 7680, 2160),
)
auto_aggr_t = run_timeline_case(
    {'automation_timing_mode': 'auto', 'operation_delay_ms': 0, 'adaptive_profile': {'stableMoveDelayMs': 10}, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
    expect_hover_ms=65.0, expect_hold_ms=30.0, expect_dwell_ms=50.0, vdesk=(-3840, 0, 7680, 2160),
)
manual_aggr_t = run_timeline_case(
    {'automation_timing_mode': 'manual', 'operation_delay_ms': 0, 'fixed_timing': {'button_hold_ms': 1, 'release_settle_ms': 1}},
    expect_hover_ms=65.0, expect_hold_ms=30.0, expect_dwell_ms=50.0, vdesk=(0, 0, 3840, 2160),
)

# --- 3. F1 回退同标志 mouse_event + 偏差 SetCursorPos 校准 + 无参 hover_nudger 桩兼容 + 异常必抬键 ---
low_events = []
recalibrated = []
class FallbackUser32:
    def GetSystemMetrics(self, idx):
        return {
            common.SM_XVIRTUALSCREEN: -3840,
            common.SM_YVIRTUALSCREEN: 0,
            common.SM_CXVIRTUALSCREEN: 7680,
            common.SM_CYVIRTUALSCREEN: 2160,
        }[int(idx)]
    def GetCursorPos(self, p_pt):
        pt = ctypes.cast(p_pt, ctypes.POINTER(ctypes.wintypes.POINT)).contents
        # 故意模拟发送后坐标偏移 1px，验证 SetCursorPos 精确校准回正
        pt.x, pt.y = -1999, 1001
        return 1
    def SetCursorPos(self, x, y):
        recalibrated.append((int(x), int(y)))
        return 1
    def SendInput(self, *a):
        return 0  # 模拟 SendInput 失败，必须回退同标志 mouse_event
    def mouse_event(self, flags, dx, dy, data, extra):
        low_events.append((int(flags), int(dx), int(dy)))

orig_mmr_api2 = mmr.get_win32_api
orig_common_api2 = common.get_win32_api
orig_sleep2 = mmr.time.sleep
mmr.get_win32_api = lambda: types.SimpleNamespace(user32=FallbackUser32())
common.get_win32_api = lambda: types.SimpleNamespace(user32=FallbackUser32())
try:
    assert common.nudge_mouse_hover(-2000, 1000) is True
    exp_fb_ax, exp_fb_ay = common.normalize_virtual_desktop_coords(-2000, 1000, -3840, 0, 7680, 2160)
    assert low_events == [(EXPECTED_ABS_MOVE_FLAGS, exp_fb_ax, exp_fb_ay)], low_events
    assert recalibrated == [(-2000, 1000)], recalibrated
    low_events.clear()
    def boom_sleep(_s):
        raise RuntimeError('abort during hold')
    mmr.time.sleep = boom_sleep
    raised = False
    try:
        mmr._send_left_click(0.001, 0.001)
    except RuntimeError:
        raised = True
    assert raised and [e[0] for e in low_events] == [mmr._MOUSEEVENTF_LEFTDOWN, mmr._MOUSEEVENTF_LEFTUP], low_events
finally:
    mmr.get_win32_api = orig_mmr_api2
    common.get_win32_api = orig_common_api2
    mmr.time.sleep = orig_sleep2

# --- 4. F2 & F3 专项反例回归：click_hold/post_click_dwell 期间 F11 急停与 Alt+Tab 失焦，必发 LEFTUP、绝不回移停泊点 ---
def run_interrupt_during_click_case(phase, kind):
    ev_stop = threading.Event()
    fg_ok = {'v': True}
    cur_p = {'p': (expected_park[0], expected_park[1])}
    moves = []
    btn_events = []
    sleeps_ms = []
    phase_state = {'in_hold': False, 'in_dwell': False, 'fired': False}
    clock = {'t': 10.0}

    def fake_mono():
        return clock['t']

    def fake_slp(sec):
        dt = max(0.0, float(sec))
        clock['t'] += dt
        sleeps_ms.append(round(dt * 1000.0, 2))
        if not phase_state['fired']:
            if phase == 'hold' and phase_state['in_hold']:
                phase_state['fired'] = True
                if kind == 'f11':
                    ev_stop.set()
                else:
                    fg_ok['v'] = False
            elif phase == 'dwell' and phase_state['in_dwell']:
                phase_state['fired'] = True
                if kind == 'f11':
                    ev_stop.set()
                else:
                    fg_ok['v'] = False

    class InterruptUser32:
        def GetSystemMetrics(self, idx):
            return {
                common.SM_XVIRTUALSCREEN: 0,
                common.SM_YVIRTUALSCREEN: 0,
                common.SM_CXVIRTUALSCREEN: 3840,
                common.SM_CYVIRTUALSCREEN: 2160,
            }[int(idx)]
        def GetCursorPos(self, p_pt):
            pt = ctypes.cast(p_pt, ctypes.POINTER(ctypes.wintypes.POINT)).contents
            pt.x, pt.y = cur_p['p']
            return 1
        def SetCursorPos(self, x, y):
            cur_p['p'] = (int(x), int(y))
            moves.append((int(x), int(y)))
            return 1
        def SendInput(self, count, p_inputs, cb_size):
            return 1
        def mouse_event(self, flags, dx, dy, data, extra):
            if int(flags) == mmr._MOUSEEVENTF_LEFTDOWN:
                phase_state['in_hold'] = True
                btn_events.append('down')
            elif int(flags) == mmr._MOUSEEVENTF_LEFTUP:
                phase_state['in_hold'] = False
                phase_state['in_dwell'] = True
                btn_events.append('up')

    api_stub = types.SimpleNamespace(user32=InterruptUser32())
    o_mmr_api = mmr.get_win32_api
    o_com_api = common.get_win32_api
    o_slp = mmr.time.sleep
    o_mono = mmr.time.monotonic
    mmr.get_win32_api = lambda: api_stub
    common.get_win32_api = lambda: api_stub
    mmr.time.sleep = fake_slp
    mmr.time.monotonic = fake_mono
    try:
        sess_i = mmr.MapMechanicRollerSession(
            {
                'preset': preset,
                'automation_timing_mode': 'manual',
                'operation_delay_ms': 60,
                'fixed_timing': {'button_hold_ms': 5000, 'release_settle_ms': 5000},  # 同时验证 F3 超大值短步急停
                'stopOnMouseMove': True,
                'playSoundOnStop': False,
            },
            stop_event=ev_stop,
            foreground_reader=lambda: (fg_ok['v'], 'Path of Exile', 'game-foreground', 'PathOfExileSteam.exe', bounds),
            poe2_checker=lambda: (False, ''),
            cursor_getter=lambda: cur_p['p'],
        )
        ok_res, code_res, _msg_res = sess_i._execute_currency_click(
            chaos_center['x'], chaos_center['y'], expected_park[0], expected_park[1]
        )
    finally:
        mmr.get_win32_api = o_mmr_api
        common.get_win32_api = o_com_api
        mmr.time.sleep = o_slp
        mmr.time.monotonic = o_mono

    expected_code = 'user_stopped' if kind == 'f11' else 'focus_lost'
    assert ok_res is False and code_res == expected_code, (phase, kind, ok_res, code_res)
    assert btn_events == ['down', 'up'], f'LEFTUP 必发: {btn_events}'
    assert moves == [(chaos_center['x'], chaos_center['y'])], f'F2 绝不可在急停/失焦后回移停泊点: {moves}'
    # F3: hold 期间按 F11，总睡眠远低于 300ms 上限与 1800ms 强杀窗口
    if phase == 'hold' and kind == 'f11':
        assert sum(sleeps_ms) <= 100.0, f'hold 期间 F11 应在 1 步(<=15ms)内退出抬键，实际总睡={sum(sleeps_ms)}ms'
    if phase == 'dwell':
        assert sum(sleeps_ms) < 400.0, f'dwell 期间急停/失焦应立即中断不睡满 500ms，实际总睡={sum(sleeps_ms)}ms'

run_interrupt_during_click_case('hold', 'f11')
run_interrupt_during_click_case('dwell', 'f11')
run_interrupt_during_click_case('dwell', 'alt_tab')

# F2: 外部注入自定义 click_sender(h, d) 期间触发 F11 与 Alt+Tab，同样绝不回移停泊点
for custom_kind in ('f11', 'alt_tab'):
    ev_c = threading.Event()
    fg_c = {'v': True}
    moves_c = []
    cur_c = {'p': (expected_park[0], expected_park[1])}
    o_slp_c = mmr.time.sleep
    mmr.time.sleep = lambda _s: None
    try:
        def custom_click(h, d):
            assert h >= 0.030 and d >= 0.050, (h, d)
            if custom_kind == 'f11':
                ev_c.set()
            else:
                fg_c['v'] = False
            return True
        sess_c2 = mmr.MapMechanicRollerSession(
            {'preset': preset, 'automation_timing_mode': 'auto', 'stopOnMouseMove': True, 'playSoundOnStop': False},
            stop_event=ev_c,
            foreground_reader=lambda: (fg_c['v'], 'Path of Exile', 'game-foreground', 'PathOfExileSteam.exe', bounds),
            poe2_checker=lambda: (False, ''),
            cursor_getter=lambda: cur_c['p'],
            cursor_setter=lambda x, y: (cur_c.__setitem__('p', (x, y)), moves_c.append((x, y)), True)[2],
            hover_nudger=lambda: True,  # 同步验证无参 hover_nudger 桩兼容
            click_sender=custom_click,
        )
        ok_c2, code_c2, _ = sess_c2._execute_currency_click(
            chaos_center['x'], chaos_center['y'], expected_park[0], expected_park[1]
        )
    finally:
        mmr.time.sleep = o_slp_c
    assert ok_c2 is False and code_c2 == ('user_stopped' if custom_kind == 'f11' else 'focus_lost'), (custom_kind, ok_c2, code_c2)
    assert moves_c == [(chaos_center['x'], chaos_center['y'])], f'自定义 click_sender 后绝不可回移停泊点: {moves_c}'

# --- 5. 悬停落稳期间用户手动移鼠 -> 立刻中止且绝不触发点击 ---
cur_abort = {'p': (expected_park[0], expected_park[1])}
abort_clicks = []
abort_sleeps = {'n': 0}
orig_sleep3 = mmr.time.sleep
def move_mid_hover(sec):
    abort_sleeps['n'] += 1
    if abort_sleeps['n'] == 1:
        cur_abort['p'] = (cur_abort['p'][0] + 180, cur_abort['p'][1])  # 模拟用户手动甩开鼠标
mmr.time.sleep = move_mid_hover
try:
    sess_abort = mmr.MapMechanicRollerSession(
        {'preset': preset, 'automation_timing_mode': 'auto', 'stopOnMouseMove': True, 'mouseMoveThresholdPx': 28, 'playSoundOnStop': False},
        stop_event=threading.Event(),
        foreground_reader=lambda: (True, 'Path of Exile', 'game-foreground', 'PathOfExileSteam.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: cur_abort['p'],
        cursor_setter=lambda x, y: (cur_abort.__setitem__('p', (x, y)), True)[1],
        hover_nudger=lambda: True,
        click_sender=lambda h, r: abort_clicks.append((h, r)) or True,
    )
    ok_click, abort_code, _abort_msg = sess_abort._execute_currency_click(chaos_center['x'], chaos_center['y'], expected_park[0], expected_park[1])
finally:
    mmr.time.sleep = orig_sleep3
assert ok_click is False and abort_code == 'mouse_moved' and not abort_clicks, (ok_click, abort_code, abort_clicks)

# --- 6. 停滞轮次（stagnant_streak > 0）自动保守退避，hover 与 dwell 递增且有上限 ---
h0, k0, d0 = s_auto_default._resolve_click_timings(stagnant_streak=0)
h1, k1, d1 = s_auto_default._resolve_click_timings(stagnant_streak=1)
h2, k2, d2 = s_auto_default._resolve_click_timings(stagnant_streak=2)
h5, k5, d5 = s_auto_default._resolve_click_timings(stagnant_streak=5)
assert round(h0 * 1000, 1) == 65.0 and round(d0 * 1000, 1) == 50.0
assert round(h1 * 1000, 1) == 90.0 and round(d1 * 1000, 1) == 65.0
assert round(h2 * 1000, 1) == 115.0 and round(d2 * 1000, 1) == 80.0
assert round(h5 * 1000, 1) == 140.0 and round(d5 * 1000, 1) == 95.0
assert k0 == k1 == k2 == k5 == 0.030

print(json.dumps({
    'ok': True,
    'auto_default': auto_default_t,
    'auto_aggr': auto_aggr_t,
    'manual_aggr': manual_aggr_t,
}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 60000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('工单 7EE99555 六图实测回归：雪地冰岩/暗树根/暗图腾防粘连削边、2D密度保蓝字不截断与纯假名分隔线过滤', () => {
  const pyCheck = `
import json, sys
import cv2
import numpy as np
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'src/assets/scripts'))})
import map_mechanic_vision as mmv

W, H = 1920, 1080

def draw_blue_card(canvas, cx, cy, cw, body_h, *, header_h=34, unid=False):
    # 魔法蓝卡标题栏（蓝框+蓝底+两端雕花）
    cv2.rectangle(canvas, (cx, cy), (cx + cw, cy + header_h), (26, 20, 18), -1)
    cv2.rectangle(canvas, (cx, cy), (cx + cw, cy + header_h), (195, 130, 115), 2)
    cv2.rectangle(canvas, (cx + 4, cy + 4), (cx + 28, cy + header_h - 4), (165, 110, 95), -1)
    cv2.rectangle(canvas, (cx + cw - 28, cy + 4), (cx + cw - 4, cy + header_h - 4), (165, 110, 95), -1)
    # 暗底正文盒
    by1 = cy + header_h
    by2 = by1 + body_h
    cv2.rectangle(canvas, (cx, by1), (cx + cw, by2), (18, 18, 18), -1)
    # 模拟 1080p 真实蓝字细笔画（非实心大块）
    def draw_stroke_line(lx1, lx2, ly, color):
        for gx in range(lx1, lx2, 12):
            cv2.line(canvas, (gx, ly), (gx + 7, ly), color, 2)
            cv2.line(canvas, (gx + 3, ly - 5), (gx + 3, ly + 7), color, 2)
            cv2.line(canvas, (gx, ly + 6), (gx + 7, ly + 6), color, 2)
    draw_stroke_line(cx + 76, cx + cw - 76, by1 + 18, (235, 145, 130))
    if unid:
        draw_stroke_line(cx + 100, cx + cw - 100, by1 + 48, (35, 35, 225))
    else:
        draw_stroke_line(cx + 12, cx + cw - 12, by1 + 48, (235, 145, 130))
    return by1, by2

# --- 场景 1（复现 070845）：亮白雪地 + 右侧紧邻蓝灰冰岩 + 下方暗色花园树根与紫球，绝不可让树根劫持宽度簇削切左侧正文 ---
img1 = np.full((H, W, 3), (185, 185, 185), dtype=np.uint8)  # 亮白雪地
draw_blue_card(img1, 295, 428, 345, 70, unid=False)
# 卡片右侧 10px 处放置蓝灰冰岩（带暗裂隙，易触发 blue_text + white_text + near_dark_local）
cv2.rectangle(img1, (648, 430), (726, 528), (155, 125, 115), -1)
for dy in range(436, 526, 12):
    cv2.line(img1, (652, dy), (720, dy + 3), (18, 18, 18), 2)
# 卡片下方放置暗色树根（w=240, 90行，远多于卡片正文行数）+ 紫色花球 + 金色掉落物标签
cv2.rectangle(img1, (395, 565), (635, 675), (20, 18, 22), -1)
for px, py in [(430, 595), (480, 625), (540, 645), (590, 610)]:
    cv2.circle(img1, (px, py), 10, (210, 130, 190), -1)
cv2.rectangle(img1, (560, 555), (660, 582), (20, 20, 20), -1)
cv2.rectangle(img1, (568, 563), (652, 574), (90, 175, 205), 2)

loc1 = mmv.locate_mechanic_card(img1)
assert loc1 is not None, '场景1雪地蓝卡应被准确检出'
cr1 = loc1['cardRegion']
assert abs(cr1['x'] - 295) <= 12, f'场景1左侧绝不可被树根宽度簇削切: {cr1}'
assert abs((cr1['x'] + cr1['width']) - 640) <= 18, f'场景1右侧绝不可粘连蓝灰冰岩: {cr1}'
assert loc1['rarity'] == 'magic', f'场景1稀有度应为 magic: {loc1["rarity"]}'

# --- 场景 2（复现 070820 锚点追踪）：未鉴定蓝卡右侧隔 18px 雪地缝紧邻暗黑图腾，必须切断图腾防 width=487 与下游 card_cx_jump ---
img2 = np.full((H, W, 3), (175, 175, 175), dtype=np.uint8)
draw_blue_card(img2, 436, 336, 294, 70, unid=True)
# 右侧 14px 雪地缝外放置 160px 宽纯黑图腾（无蓝/红词缀文字）
cv2.rectangle(img2, (746, 320), (910, 470), (10, 14, 12), -1)
loc2 = mmv.locate_mechanic_card(img2, anchor=(582.0, 395.0))
assert loc2 is not None, '场景2未鉴定蓝卡应被准确检出'
cr2 = loc2['cardRegion']
cx2 = cr2['x'] + cr2['width'] / 2.0
assert cr2['width'] <= 340, f'场景2必须切断右侧暗图腾，绝不可膨胀到 ~487px: {cr2}'
assert abs(cx2 - 583.0) <= 22.0, f'场景2卡片中心必须稳定贴近真中心防 card_cx_jump: cx={cx2}, {cr2}'
assert loc2['rarity'] == 'magic', f'场景2稀有度应保持 magic 而非被图腾稀释为 normal: {loc2["rarity"]}'

# --- 场景 3（复现 031528 窄粗框）：5 行密集蓝字稀有卡粗框右沿贴近卡边时，2D 密度绝不可切掉右侧 >=15% 蓝字 ---
img3 = np.full((H, W, 3), (170, 170, 170), dtype=np.uint8)
cx3, cy3, cw3, hdr3, bh3 = 756, 157, 372, 54, 156
cv2.rectangle(img3, (cx3, cy3), (cx3 + cw3, cy3 + hdr3), (26, 36, 46), -1)
cv2.rectangle(img3, (cx3, cy3), (cx3 + cw3, cy3 + hdr3), (65, 180, 225), 2)
cv2.rectangle(img3, (cx3, cy3 + hdr3), (cx3 + cw3, cy3 + hdr3 + bh3), (18, 18, 18), -1)
# 5 行密集蓝字横跨全宽
for row_i in range(5):
    ly = cy3 + hdr3 + 20 + row_i * 28
    for gx in range(cx3 + 14, cx3 + cw3 - 14, 11):
        cv2.line(img3, (gx, ly), (gx + 7, ly), (235, 145, 130), 2)
        cv2.line(img3, (gx + 3, ly - 5), (gx + 3, ly + 7), (235, 145, 130), 2)
# 紧贴卡片右外沿 2px 处有小块暗影使窄粗框右缘触发 side_edge_leak
cv2.rectangle(img3, (cx3 + cw3, cy3 + hdr3), (cx3 + cw3 + 22, cy3 + hdr3 + bh3), (20, 20, 20), -1)
box3 = mmv._extract_body_box(img3, (554, 186, cx3 + cw3 + 2, 726), ref_size=(W, H))
assert box3 is not None, '场景3窄粗框应外扩完整提取'
assert (box3[2] - box3[0]) >= 340, f'场景3绝不可被 2D 密度截断成 ~244px 半截卡: {box3}'

# --- 场景 4（复现 070820 & 070921 分隔线/底框假名误识）：纯日文假名/符号伪行必须过滤，真词缀零误伤 ---
cls_res = mmv.classify_body_lines([
    {'text': '由神圣动物守卫', 'color': 'blue', 'region': {'x': 80, 'y': 10, 'width': 160, 'height': 20}},
    {'text': 'ニーース', 'color': 'blue', 'region': {'x': 60, 'y': 32, 'width': 220, 'height': 6}},
    {'text': '神圣动物为魔法的几率提高148%', 'color': 'blue', 'region': {'x': 12, 'y': 46, 'width': 320, 'height': 21}},
    {'text': 'こーッッススーーーーニーア', 'color': 'unknown', 'region': {'x': 3, 'y': 128, 'width': 350, 'height': 9}},
    {'text': '---===---', 'color': 'unknown', 'region': {'x': 10, 'y': 134, 'width': 300, 'height': 4}},
])
assert cls_res['guardLines'] == ['由神圣动物守卫'], cls_res
assert cls_res['affixLines'] == ['神圣动物为魔法的几率提高148%'], cls_res

print(json.dumps({'ok': True, 'cr1': cr1, 'cr2': cr2, 'box3': list(box3)}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 60000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('回归(暮色沙丘暗地慢/超时)：单侧暗地粘连纯黑分层锁卡、39%居中金色分隔线 fastBodyOcr 与巨型 prefilter ROI 去重', () => {
  const pyCheck = `
import json, sys, threading, time
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts').replace(/\\/g, '\\\\')}')
import map_mechanic_vision as vis
import map_mechanic_roller as mmr

templates = {k: art for k, _n, art in vis.load_currency_templates()}
engine = vis.get_ocr_engine()
vis.warmup_ocr_engine(engine)

def build_dusk_dunes_scene(W, H):
    scale_x = W / 2000.0
    scale_y = H / 1081.0
    # 模拟暮色沙丘暗色调地图：左侧大片暗绿地面(max_ch=16..34)紧贴卡片左沿，右侧亮绿草地(max_ch=68)，
    # 使默认 dark_thr=44 形成单侧暗地粘连(roi_dark_ratio>0.55 且 spans_full_roi=False)
    img = np.full((H, W, 3), (12, 22, 16), dtype=np.uint8)
    cx = int(round(412 * scale_x))
    cy = int(round(281 * scale_y))
    cw = int(round(396 * scale_x))
    hdr_h = int(round(56 * scale_y))
    by1 = cy + hdr_h
    bh = int(round(138 * scale_y))
    by2 = by1 + bh

    # 卡片左侧 12px 暗绿边缝(max_ch=32) + 更左大片暗坑(max_ch=16)
    seam_w = max(8, int(round(12 * scale_x)))
    img[:, max(0, cx - seam_w):cx] = (18, 32, 24)
    # 卡片右侧亮绿草地(max_ch=68)与散落金色/蓝色地面特效噪声
    img[:, cx + cw:] = (28, 68, 48)
    for nx in range(int(round(920 * scale_x)), int(round(1650 * scale_x)), max(60, int(round(110 * scale_x)))):
        for ny in range(int(round(220 * scale_y)), int(round(760 * scale_y)), max(60, int(round(130 * scale_y)))):
            cv2.circle(img, (nx, ny), max(6, int(round(9 * scale_x))), (165, 115, 70), -1)
            cv2.rectangle(img, (nx + 16, ny + 8), (nx + 36, ny + 20), (35, 130, 175), -1)

    # 双行稀有金色标题栏 + 纯黑正文盒(max_ch=6)
    cv2.rectangle(img, (cx, cy), (cx + cw, by1), (20, 26, 32), -1)
    cv2.rectangle(img, (cx, cy), (cx + cw, by1), (62, 148, 198), max(2, int(round(2 * scale_y))))
    orn_w = int(round(44 * scale_x))
    cv2.rectangle(img, (cx + 4, cy + 4), (cx + orn_w, by1 - 4), (58, 142, 188), -1)
    cv2.rectangle(img, (cx + cw - orn_w, cy + 4), (cx + cw - 4, by1 - 4), (58, 142, 188), -1)
    cv2.rectangle(img, (cx, by1), (cx + cw, by2), (4, 6, 5), -1)

    # 仅占正文宽度 39% 的居中金色细分隔线（旧阈值 >=45% 必然漏检导致 fastBodyOcr 作废回退 Det）
    div_y = by1 + int(round(34 * scale_y))
    div_w = int(round(cw * 0.39))
    div_x1 = cx + (cw - div_w) // 2
    div_h = max(2, int(round(2 * scale_y)))
    cv2.rectangle(img, (div_x1, div_y), (div_x1 + div_w, div_y + div_h), (56, 102, 134), -1)

    pil_img = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(pil_img)
    font_title = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', max(14, int(round(18 * scale_y))))
    font_body = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', max(13, int(round(16 * scale_y))))
    draw.text((cx + int(round(145 * scale_x)), cy + int(round(4 * scale_y))), '虬结 植株', font=font_title, fill=(255, 255, 119))
    draw.text((cx + int(round(150 * scale_x)), cy + int(round(28 * scale_y))), '鲜活根须', font=font_title, fill=(255, 255, 119))
    draw.text((cx + int(round(132 * scale_x)), by1 + int(round(8 * scale_y))), '由神圣动物守卫', font=font_body, fill=(195, 195, 195))
    affixes = [
        '额外生成 6 只稀有 3 阶神圣动物',
        '遭遇战完成时释放的荒林鬼灵提高 73%',
        '神圣动物掉落的命能数量提高 93%',
        '3 阶神圣动物额外掉落一叠未知命运卡',
    ]
    for idx, txt in enumerate(affixes):
        ly = by1 + int(round((40 + idx * 22) * scale_y))
        draw.text((cx + int(round(26 * scale_x)), ly), txt, font=font_body, fill=(136, 136, 255))
    img = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)

    # 下方混沌石 + 重铸石托盘
    icon_h = max(28, int(round(H * 0.0345)))
    ty = by2 + max(10, int(round(14 * scale_y)))
    slot_step = int(round(icon_h * 1.65))
    start_x = cx + (cw - slot_step - icon_h) // 2
    for idx, key in enumerate(('chaos', 'scouring')):
        art = templates[key]
        iw = max(8, int(round(icon_h * art.shape[1] / art.shape[0])))
        scaled = cv2.resize(art, (iw, icon_h), interpolation=cv2.INTER_AREA)
        ix = start_x + idx * slot_step
        pad = max(4, icon_h // 7)
        cv2.rectangle(img, (ix - pad, ty - pad), (ix + iw + pad, ty + icon_h + pad), (14, 16, 16), -1)
        alpha = scaled[:, :, 3:4].astype(np.float32) / 255.0
        patch = img[ty:ty + icon_h, ix:ix + iw].astype(np.float32)
        img[ty:ty + icon_h, ix:ix + iw] = np.uint8(scaled[:, :, :3] * alpha + patch * (1.0 - alpha))

    return img, {'x': cx, 'y': cy, 'width': cw, 'height': by2 - cy, 'by1': by1, 'by2': by2, 'div_rel_y': div_y - by1}

# 1. 验证 1080p 与 4K 暗地单侧粘连场景：精准锁卡、不腰斩、39% 居中分隔线检出、fastBodyOcr=True、零双倍通货扫描
metrics_summary = {}
for tag, (W, H) in [('1080p', (2000, 1081)), ('4K', (3840, 2160))]:
    scene, gt = build_dusk_dunes_scene(W, H)
    # 校验 39% 宽度居中金色分隔线直接检出
    raw_body = scene[gt['by1']:gt['by2'], gt['x']:gt['x'] + gt['width']]
    det_div = vis._find_body_divider_y(raw_body)
    assert det_div is not None and abs(det_div - gt['div_rel_y']) <= max(4, int(round(H * 0.005))), (tag, det_div, gt['div_rel_y'])

    # 模拟热键锚点在卡片正中（首帧 initial_anchor_roi）与无锚点全图
    anc = (gt['x'] + gt['width'] / 2.0, gt['y'] + gt['height'] / 2.0)
    init_roi = mmr._compute_initial_anchor_roi(anc, W, H)
    assert init_roi is not None
    ox, oy, rw, rh = init_roi
    obs_init = vis.analyze_mechanic_frame(
        scene[oy:oy + rh, ox:ox + rw],
        anchor=anc,
        engine=engine,
        include_title_ocr=False,
        fast_skip_body_ocr=True,
        roi_offset=(ox, oy),
        full_frame_size=(W, H),
    )
    assert obs_init['found'] is True, f'{tag} 暗地单侧粘连首帧不应漏检'
    assert obs_init['fastBodyOcr'] is True, f'{tag} 应走 fastBodyOcr 不因 39% 分隔线回退 Det: {obs_init["metrics"]}'
    assert obs_init['trayAnchoredRecovery'] is False, f'{tag} 不应腰斩正文触发双倍通货扫描: {obs_init["bodyRegion"]}'
    assert abs(obs_init['cardRegion']['width'] - gt['width']) <= max(16, int(round(W * 0.015))), (tag, obs_init['cardRegion'], gt)
    assert obs_init['bodyRegion']['height'] >= int(round((gt['by2'] - gt['by1']) * 0.85)), (tag, obs_init['bodyRegion'], gt)
    assert obs_init['currencyKeys'] == ['chaos', 'scouring'], (tag, obs_init['currencyKeys'])
    assert len(obs_init['affixLines']) == 4, (tag, obs_init['affixLines'])

    # 校验无锚点全图扫描同样精准检出
    obs_full = vis.analyze_mechanic_frame(
        scene,
        anchor=None,
        engine=engine,
        include_title_ocr=False,
        fast_skip_body_ocr=True,
    )
    assert obs_full['found'] is True and obs_full['fastBodyOcr'] is True and obs_full['currencyKeys'] == ['chaos', 'scouring'], (tag, obs_full['metrics'], obs_full.get('currencyKeys'))

    # 校验追踪 ROI + 锁定 iconSize 稳态路径
    icon_sz = mmr._extract_locked_icon_size(obs_init)
    trk_roi = mmr._compute_tracking_roi(obs_init['cardRegion'], W, H)
    tox, toy, trw, trh = trk_roi
    obs_trk = vis.analyze_mechanic_frame(
        scene[toy:toy + trh, tox:tox + trw],
        anchor=anc,
        engine=engine,
        include_title_ocr=False,
        fast_skip_body_ocr=True,
        roi_offset=(tox, toy),
        full_frame_size=(W, H),
        hint_icon_size=icon_sz,
    )
    assert obs_trk['found'] is True and obs_trk['fastBodyOcr'] is True and obs_trk['trayAnchoredRecovery'] is False
    assert obs_trk['currencyKeys'] == ['chaos', 'scouring']
    metrics_summary[tag] = {'init': obs_init['metrics'], 'trk': obs_trk['metrics']}

# 2. 验证巨型 prefilter ROI (>=72% 全图面积) 在 skip_full_coverage=True 时直接跳过，绝不重复全图扫描；小 ROI 正常放行
sess = mmr.MapMechanicRollerSession({'preset': {'strategy': 'chaos', 'targetGroups': []}, 'playSoundOnStop': False}, stop_event=threading.Event(), engine=engine)
dummy_full = np.zeros((1080, 1920, 3), dtype=np.uint8)
analyze_calls = []
orig_pf = mmr.fast_screen_has_card_candidate
orig_call = mmr._call_analyze_frame
try:
    mmr.fast_screen_has_card_candidate = lambda frame, full_frame_size=None: (True, [(0, 10, 1920, 960)])
    mmr._call_analyze_frame = lambda *a, **kw: (analyze_calls.append(kw.get('roi_offset')), {'found': False})[1]
    res_skip = sess._analyze_via_prefilter_rois(
        dummy_full, anchor=None, engine=engine, include_title_ocr=False, fast_skip_body_ocr=True, hint_icon_size=None, skip_full_coverage=True
    )
    assert res_skip[0] is None and len(analyze_calls) == 0, f'巨型全图 prefilter ROI 必须跳过防双倍全图扫描: {analyze_calls}'

    # 小聚焦 ROI (<72% 面积) 应正常放行
    mmr.fast_screen_has_card_candidate = lambda frame, full_frame_size=None: (True, [(350, 220, 900, 620)])
    res_small = sess._analyze_via_prefilter_rois(
        dummy_full, anchor=None, engine=engine, include_title_ocr=False, fast_skip_body_ocr=True, hint_icon_size=None, skip_full_coverage=True
    )
    assert len(analyze_calls) == 1 and analyze_calls[0] == (350, 220), analyze_calls
finally:
    mmr.fast_screen_has_card_candidate = orig_pf
    mmr._call_analyze_frame = orig_call

print(json.dumps({'ok': True, 'metrics': metrics_summary}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 60000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('Item 530 红队盲审回归(F1/F2/F3)：半透明贴边亮底不裁窄数值、满屏50蓝字掉落不挤出纯白卡与8px金字低置信回退Det', () => {
  const pyCheck = `
import json, sys
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts').replace(/\\/g, '\\\\')}')
import map_mechanic_vision as vis

engine = vis.get_ocr_engine()
vis.warmup_ocr_engine(engine)

# === 1. P1-F1: 半透明稀有黄卡右半叠加 +18 亮底（1080p 与 4K 跨明暗雪地）+ ROI 左沿紧贴卡片 2px ===
for tag, (W, H) in [('1080p_f1', (1920, 1080)), ('4K_f1', (3840, 2160))]:
    sx, sy = W / 1920.0, H / 1080.0
    img = np.full((H, W, 3), (28, 34, 38), dtype=np.uint8)
    cx = int(round(317 * sx))
    cy = int(round(163 * sy))
    cw = int(round(420 * sx))
    hdr_h = int(round(56 * sy))
    by1 = cy + hdr_h
    bh = int(round(115 * sy))
    by2 = by1 + bh
    # 左侧暗影地面(max_ch=26) + 右侧亮石/雪地(max_ch=90)
    img[:, :cx + cw // 2] = (18, 26, 22)
    img[:, cx + cw // 2:] = (76, 84, 90)
    # 标题栏
    cv2.rectangle(img, (cx, cy), (cx + cw, by1), (22, 28, 34), -1)
    cv2.rectangle(img, (cx, cy), (cx + cw, by1), (64, 150, 200), max(2, int(round(2 * sy))))
    orn_w = int(round(44 * sx))
    cv2.rectangle(img, (cx + 4, cy + 4), (cx + orn_w, by1 - 4), (58, 142, 188), -1)
    cv2.rectangle(img, (cx + cw - orn_w, cy + 4), (cx + cw - 4, by1 - 4), (58, 142, 188), -1)
    # 半透明正文：左半 56% 深黑(max_ch=12)，右半 44% 叠亮 +18 变为 max_ch=30（模拟 070921 / 雪地透底）
    mid_x = cx + int(round(cw * 0.56))
    cv2.rectangle(img, (cx, by1), (mid_x, by2), (10, 12, 11), -1)
    cv2.rectangle(img, (mid_x, by1), (cx + cw, by2), (28, 30, 30), -1)

    pil_img = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(pil_img)
    f_title = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', max(14, int(round(18 * sy))))
    f_body = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', max(13, int(round(16 * sy))))
    draw.text((cx + int(round(150 * sx)), cy + int(round(4 * sy))), '腐化 植株', font=f_title, fill=(255, 255, 119))
    draw.text((cx + int(round(155 * sx)), cy + int(round(28 * sy))), '鲜活根须', font=f_title, fill=(255, 255, 119))
    lines_f1 = [
        '神圣动物怪物群规模提高 46%',
        '额外生成 3 只稀有 3 阶神圣动物',
        '神圣动物掉落的命能数量提高 81%',
        '神圣动物为魔法的几率提高 145%',
    ]
    for idx, txt in enumerate(lines_f1):
        draw.text((cx + int(round(24 * sx)), by1 + int(round((10 + idx * 24) * sy))), txt, font=f_body, fill=(136, 136, 255))
    img = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)

    # ROI 左沿紧贴卡片左侧 2px（触发 outer_edge_touch=True）
    roi_x1 = max(0, cx - max(2, int(round(2 * sx))))
    roi_y1 = max(0, cy - int(round(80 * sy)))
    roi_x2 = min(W, cx + cw + int(round(140 * sx)))
    roi_y2 = min(H, by2 + int(round(160 * sy)))
    obs_f1 = vis.analyze_mechanic_frame(
        img[roi_y1:roi_y2, roi_x1:roi_x2],
        anchor=(cx + cw / 2.0, cy + (by2 - cy) / 2.0),
        engine=engine,
        include_title_ocr=False,
        fast_skip_body_ocr=True,
        roi_offset=(roi_x1, roi_y1),
        full_frame_size=(W, H),
    )
    assert obs_f1['found'] is True, tag
    assert abs(obs_f1['cardRegion']['width'] - cw) <= max(18, int(round(W * 0.015))), (tag, obs_f1['cardRegion'], cw)
    joined_f1 = ' | '.join(obs_f1.get('affixLines') or [])
    for tok in ('46%', '81%', '145%'):
        assert tok in joined_f1, f'{tag} 丢失百分比数值 {tok}: {obs_f1.get("affixLines")}'

# === 2. P1-F2: 纯中性普通白卡(br_px == 0) + 非卡区 50 枚蓝字掉落标签，max_cards=1 与 2 均 100% 检出白卡 ===
W2, H2 = 1920, 1080
white_scene = np.full((H2, W2, 3), (66, 74, 70), dtype=np.uint8)
wcx, wcy, wcw, whdr, wbh = 345, 264, 300, 32, 42
wby1 = wcy + whdr
wby2 = wby1 + wbh
# 纯黑正文 + 纯中性灰银标题栏（后画标题栏保留完整 2px 下边框）+ 纯白灰守卫文字（零蓝色/红色像素，br_px == 0）
cv2.rectangle(white_scene, (wcx, wby1), (wcx + wcw, wby2), (8, 8, 8), -1)
cv2.rectangle(white_scene, (wcx, wcy), (wcx + wcw, wby1), (26, 26, 26), -1)
cv2.rectangle(white_scene, (wcx, wcy), (wcx + wcw, wby1), (182, 182, 182), 2)
cv2.rectangle(white_scene, (wcx + 4, wcy + 4), (wcx + 38, wby1 - 4), (168, 168, 168), -1)
cv2.rectangle(white_scene, (wcx + wcw - 38, wcy + 4), (wcx + wcw - 4, wby1 - 4), (168, 168, 168), -1)
pil_w = Image.fromarray(cv2.cvtColor(white_scene, cv2.COLOR_BGR2RGB))
draw_w = ImageDraw.Draw(pil_w)
font_w = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 16)
draw_w.text((wcx + 108, wcy + 4), '奥术保险箱', font=font_w, fill=(210, 210, 210))
draw_w.text((wcx + 88, wby1 + 10), '被 3 群怪物守护', font=font_w, fill=(195, 195, 195))
white_scene = cv2.cvtColor(np.array(pil_w), cv2.COLOR_RGB2BGR)

placed = 0
for gy in range(150, 820, 48):
    for gx in range(70, 1560, 130):
        if placed >= 50:
            break
        if not (gx + 96 < wcx - 40 or gx > wcx + wcw + 40 or gy + 24 < wcy - 40 or gy > wby2 + 165):
            continue
        cv2.rectangle(white_scene, (gx, gy), (gx + 84, gy + 18), (10, 10, 12), -1)
        for tx in range(gx + 6, gx + 78, 8):
            cv2.rectangle(white_scene, (tx, gy + 4), (tx + 5, gy + 14), (255, 136, 136), -1)
        placed += 1
    if placed >= 50:
        break
assert placed == 50, placed
for mc in (1, 2):
    found_cards = vis.locate_mechanic_cards(white_scene, anchor=None, max_cards=mc)
    hit_white = any(abs(c['cardRegion']['x'] - wcx) <= 24 and abs(c['cardRegion']['y'] - wcy) <= 24 for c in found_cards)
    assert hit_white, f'50 枚蓝字掉落标签下 max_cards={mc} 必须检出纯白卡: {found_cards}'

# === 3. P1/P2-F3: 1080p 8px 高金色英文行 "are corrupted" 在 text_rec 低置信 0.2 时必须触发 Det 回退救回 3/3 行 ===
body_f3 = np.full((110, 380, 3), (8, 8, 8), dtype=np.uint8)
pil_f3 = Image.fromarray(cv2.cvtColor(body_f3, cv2.COLOR_BGR2RGB))
draw_f3 = ImageDraw.Draw(pil_f3)
f_en = ImageFont.truetype('C:/Windows/Fonts/arial.ttf', 11)
f_cn = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 16)
draw_f3.text((150, 12), 'are corrupted', font=f_en, fill=(210, 165, 75))
draw_f3.text((110, 42), 'contains an extra scarab', font=f_en, fill=(205, 205, 205))
draw_f3.text((110, 72), '怪物群规模扩大 40%', font=f_cn, fill=(136, 136, 255))
body_f3 = cv2.cvtColor(np.array(pil_f3), cv2.COLOR_RGB2BGR)

class LowConfFirstLineEngine:
    def __init__(self, real_eng):
        self._real = real_eng
    def text_rec(self, rec_in):
        out = self._real.text_rec(rec_in)
        txts = list(out.txts)
        scores = list(out.scores)
        if txts:
            txts[0] = 'are'
            scores[0] = 0.20
        class _R: pass
        r = _R()
        r.txts = tuple(txts)
        r.scores = tuple(scores)
        return r
    def __call__(self, img_rgb):
        return self._real(img_rgb)

bands_f3, fb_f3 = vis._segment_body_text_lines(body_f3, frame_height=1080)
assert not fb_f3 and len(bands_f3) == 3 and (bands_f3[0]['y2'] - bands_f3[0]['y1']) <= 9, bands_f3
f3_lines, f3_used_fast = vis._ocr_body_lines_adaptive(LowConfFirstLineEngine(engine), body_f3, frame_height=1080)
assert f3_used_fast is False, f'8px 金色真实文字行低置信严禁静默丢弃，应回退 Det: {f3_lines}'
assert len(f3_lines) == 3 and any('corrupted' in l['text'].lower() for l in f3_lines), f3_lines

print(json.dumps({'ok': True}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 60000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
})

test('Item 623: 玩法洗词移除最大操作次数设置与硬上限，老配置静默兼容、超 5000 次不因次数停机且 UI/活动栏无分母', () => {
  // 1. 老配置带 maxOperations 自动兼容忽略，不报错也不残留字段
  const normalized = normalizeMechanicRollerConfig({
    enabled: true,
    maxOperations: 100,
    stopOnMouseMove: true,
    presets: createDefaultMechanicRollerConfig('cn').presets
  })
  assert.equal(normalized.enabled, true)
  assert.equal('maxOperations' in normalized, false)

  // 2. UI 与全局活动条仅显示“已操作 X 次”，不包含最大操作次数表单项与上限分母
  const tabSource = fs.readFileSync(path.join(ROOT, 'src/domains/combat/MapMechanicRollerTab.vue'), 'utf8')
  assert.doesNotMatch(tabSource, /最大操作次数/)
  assert.doesNotMatch(tabSource, /maxOperations/)
  assert.match(tabSource, /已操作\s*\{\{\s*store\.operations\s*\}\}\s*次/)

  const tasks = collectActiveTasks({
    mapMechanicRoller: { running: true, operations: 2345 }
  })
  const rollerTask = tasks.find(task => task.id === 'map-mechanic-roller')
  assert.ok(rollerTask)
  assert.equal(rollerTask.detail, '已操作 2345 次')

  // 3. Python 侧：即便老配置传入 maxOperations=1，且连续操作超过 100/2000/5000 次（第 5005 次命中），也不触发次数上限停机
  const pyCheck = `
import json, sys, threading
import numpy as np

sys.path.insert(0, r'${path.join(ROOT, 'src/assets/scripts')}')
import map_mechanic_roller as mmr

bounds = {'left': 0, 'top': 0, 'right': 1920, 'bottom': 1080}
dummy_frame = np.full((320, 480, 3), 24, dtype=np.uint8)
cr = {'x': 760, 'y': 240, 'width': 400, 'height': 180}
preset = {
    'strategy': 'chaos',
    'targetGroups': [{'id': 'g1', 'name': '目标', 'enabled': True, 'matchMode': 'all', 'rules': [{'enabled': True, 'keyword': '神圣动物生成率提高', 'operator': '>=', 'value': 5005}]}],
    'blacklist': [],
}
state = {'clicks': 0}

def make_obs(val):
    return {
        'found': True, 'rarity': 'rare', 'unidentified': False, 'corrupted': False,
        'screenClipped': False, 'clipReason': '', 'occlusionConflict': False,
        'affixLines': [f'神圣动物生成率提高 {val}%'], 'affixLineItems': [],
        'cardRegion': dict(cr),
        'bodyRegion': {'x': 760, 'y': 290, 'width': 400, 'height': 130},
        'trayRegion': {'x': 820, 'y': 420, 'width': 280, 'height': 80},
        'currencies': [
            {'key': 'chaos', 'name': '混沌石', 'confidence': 0.96, 'iconSize': 36, 'center': {'x': 920, 'y': 456}, 'region': {'x': 902, 'y': 438, 'width': 36, 'height': 36}},
            {'key': 'scouring', 'name': '重铸石', 'confidence': 0.96, 'iconSize': 36, 'center': {'x': 980, 'y': 456}, 'region': {'x': 962, 'y': 438, 'width': 36, 'height': 36}},
        ],
        'currencyKeys': ['chaos', 'scouring'], 'metrics': {},
    }

orig_analyze = mmr.analyze_mechanic_frame
orig_sleep = mmr.time.sleep
mmr.analyze_mechanic_frame = lambda _f, **kw: make_obs(state['clicks'])
mmr.time.sleep = lambda _s: None
events = []
try:
    sess = mmr.MapMechanicRollerSession(
        {
            'preset': preset,
            'maxOperations': 1,
            'playSoundOnStop': False,
            'stopOnMouseMove': False,
            'afterClickDelayMs': 0,
            'matchSteadyVerifyMs': 0,
            'inFlightRttGuardMs': 0,
            'operation_delay_ms': 0,
            'fixed_timing': {'button_hold_ms': 0, 'release_settle_ms': 0},
        },
        stop_event=threading.Event(),
        engine=object(),
        emit_fn=lambda ev, **kw: events.append((ev, kw)),
        foreground_reader=lambda: (True, 'Path of Exile', 'fg', 'PathOfExile.exe', bounds),
        poe2_checker=lambda: (False, ''),
        cursor_getter=lambda: (300, 300),
        cursor_setter=lambda x, y: True,
        click_sender=lambda h, r: (state.__setitem__('clicks', state['clicks'] + 1), True)[1],
        frame_capturer=lambda rect, grabber=None: dummy_frame[:min(rect['height'], 320), :min(rect['width'], 480)].copy(),
    )
    sess._verify_target_still_present_before_click = lambda **kw: True
    sess._wait_after_click = lambda **kw: (True, None, None)
    sess._interruptible_sleep = lambda _s: (True, None, None)
    res = sess.run_roll()
finally:
    mmr.analyze_mechanic_frame = orig_analyze
    mmr.time.sleep = orig_sleep

assert not hasattr(sess, 'max_operations')
assert res['stopCode'] == 'matched' and res['operations'] == 5005 and state['clicks'] == 5005, (res, state)
assert all('maxOperations' not in kw for _ev, kw in events), '事件载荷不应再包含 maxOperations'
print(json.dumps({'ok': True, 'operations': res['operations']}))
`
  const out = execFileSync(PYTHON_EXE, ['-c', pyCheck], { encoding: 'utf8', timeout: 60000 })
  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1))
  assert.equal(parsed.ok, true)
  assert.equal(parsed.operations, 5005)
})

test('玩法洗词 stderr 尾部异常提取、8KB 有界缓冲、共享日志写入与 cv2 加载失败友好中文映射 (FB-20261229-E3BE9C59)', async () => {
  // 1) 纯函数：忽略纯 INFO 日志
  assert.equal(formatMechanicWorkerStderrError('[INFO] RapidOCR initialized\n'), '')

  // 2) 纯函数：非 cv2 超长多帧 Traceback 应保留末行真实异常，不从头部 400 字符截断
  const deepFrames = Array.from({ length: 12 }, (_, idx) => (
    `  File "C:\\Users\\Administrator\\AppData\\Local\\Programs\\poe-cn-helper\\resources\\frame_${idx}.py", line ${10 + idx}, in step_${idx}\n    run_step_${idx}()`
  )).join('\n')
  const nonCv2Traceback = `Traceback (most recent call last):\n${deepFrames}\nRuntimeError: OCR inference session corrupted at final stage`
  const formattedNonCv2 = formatMechanicWorkerStderrError(nonCv2Traceback)
  assert.match(formattedNonCv2, /RuntimeError: OCR inference session corrupted at final stage/)
  assert.doesNotMatch(formattedNonCv2, /frame_0\.py/)

  // 3) 纯函数：各类 cv2 加载失败映射为清晰中文提示并附带尾部关键报错摘要
  for (const sample of [
    {
      text: 'Traceback (most recent call last):\n  File "C:\\Users\\Administrator\\AppData\\Local\\Programs\\poe-cn-helper\\resources\\python-runtime\\Lib\\site-packages\\cv2\\__init__.py", line 181, in <module>\n    bootstrap()\nImportError: ERROR: recursion is detected during loading of "cv2" binary extensions. Check OpenCV installation.',
      expectedTail: /recursion is detected/
    },
    {
      text: 'Traceback (most recent call last):\n  File "C:\\app\\site-packages\\cv2\\__init__.py", line 111, in bootstrap\n    load_first_config(["config.py"], True)\nImportError: OpenCV loader: missing configuration file: [\'config.py\'].',
      expectedTail: /missing configuration file/
    },
    {
      text: 'Traceback (most recent call last):\n  File "C:\\app\\map_mechanic_roller.py", line 37, in <module>\n    import cv2\nPermissionError: [WinError 5] 拒绝访问 cv2.pyd',
      expectedTail: /PermissionError: \[WinError 5\] 拒绝访问 cv2\.pyd/
    }
  ]) {
    const mapped = formatMechanicWorkerStderrError(sample.text)
    assert.match(mapped, /内置视觉组件（cv2）缺失、损坏或被安全软件拦截/)
    assert.match(mapped, /杀毒软件隔离区/)
    assert.match(mapped, sample.expectedTail)
  }

  // 4) 端到端：分块 stderr（首块仅 Traceback 头，次块长路径 + cv2 bootstrap DLL 失败）+ 共享日志写入
  const logBuffer = createPythonLogBuffer({ maxLines: 50, homeDirectory: 'C:\\Users\\Administrator' })
  const child = new EventEmitter()
  child.pid = 42424
  child.killed = false
  child.exitCode = null
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()
  child.kill = () => { child.killed = true; return true }

  const statusEvents = []
  const manager = new MapMechanicRollerManager({
    python: {
      resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'C:\\runtime\\python.exe' })
    },
    resolveScriptPath: () => 'C:\\runtime\\map_mechanic_roller.py',
    onStatus: payload => statusEvents.push(payload),
    spawnWorker: () => {
      setTimeout(() => {
        child.stderr.write('Traceback (most recent call last):\r\n')
        child.stderr.write(
          '  File "C:\\Users\\Administrator\\AppData\\Local\\Programs\\poe-cn-helper\\resources\\map_mechanic_roller.py", line 37, in <module>\r\n'
          + '    import cv2  # noqa: E402\r\n'
          + '    ^^^^^^^^^^\r\n'
          + '  File "C:\\Users\\Administrator\\AppData\\Local\\Programs\\poe-cn-helper\\resources\\python-runtime\\Lib\\site-packages\\cv2\\__init__.py", line 181, in <module>\r\n'
          + '    bootstrap()\r\n'
          + '    ~~~~~~~~~^^\r\n'
          + '  File "C:\\Users\\Administrator\\AppData\\Local\\Programs\\poe-cn-helper\\resources\\python-runtime\\Lib\\site-packages\\cv2\\__init__.py", line 153, in bootstrap\r\n'
          + '    native_module = importlib.import_module("cv2")\r\n'
          + 'ImportError: DLL load failed while importing cv2: 找不到指定的模块。\r\n'
        )
        child.exitCode = 1
        child.emit('close', 1)
      }, 10)
      return child
    },
    pythonLogBuffer: logBuffer,
    autoRewarmDelayMs: 60000
  })

  const cfg = createDefaultMechanicRollerConfig('cn')
  cfg.enabled = true
  manager.syncRuntimeConfig({ enabled: true, config: cfg })
  const prewarmRes = await manager.prewarm({ primeOverlay: false, prewarmWorker: true })
  assert.equal(prewarmRes.success, false)
  assert.match(prewarmRes.error, /内置视觉组件（cv2）缺失、损坏或被安全软件拦截/)
  assert.match(prewarmRes.error, /DLL load failed while importing cv2/)
  assert.equal(manager.lastError, prewarmRes.error)
  assert.equal(manager.getStatus().lastError, prewarmRes.error)
  assert.ok(statusEvents.some(ev => ev.lastError === prewarmRes.error))

  const captured = logBuffer.snapshot()
  assert.ok(captured.length >= 4, `共享日志应记录完整多行 stderr，实际 ${captured.length} 行`)
  assert.ok(captured.every(entry => entry.source === 'map-mechanic-roller'))
  assert.ok(captured.some(entry => /DLL load failed while importing cv2/.test(entry.line)))

  // 5) 端到端：超过 8KB 的超长 stderr 仍能有界截断并提取尾部真实异常
  const bigChild = new EventEmitter()
  bigChild.pid = 42425
  bigChild.killed = false
  bigChild.exitCode = null
  bigChild.stdout = new PassThrough()
  bigChild.stderr = new PassThrough()
  bigChild.stdin = new PassThrough()
  bigChild.kill = () => { bigChild.killed = true; return true }

  const bigManager = new MapMechanicRollerManager({
    python: {
      resolvePythonRuntimeAsync: async () => ({ ready: true, path: 'C:\\runtime\\python.exe' })
    },
    resolveScriptPath: () => 'C:\\runtime\\map_mechanic_roller.py',
    spawnWorker: () => {
      setTimeout(() => {
        bigChild.stderr.write('[INFO] warmup noise\r\n'.repeat(600))
        bigChild.stderr.write('Traceback (most recent call last):\r\n  File "C:\\worker.py", line 99, in main\r\nValueError: tail-error-after-12kb\r\n')
        bigChild.exitCode = 1
        bigChild.emit('close', 1)
      }, 10)
      return bigChild
    },
    pythonLogBuffer: createPythonLogBuffer({ maxLines: 20 }),
    autoRewarmDelayMs: 60000
  })
  bigManager.syncRuntimeConfig({ enabled: true, config: cfg })
  const bigResult = await bigManager.prewarm({ primeOverlay: false, prewarmWorker: true })
  assert.equal(bigResult.success, false)
  assert.match(bigResult.error, /ValueError: tail-error-after-12kb/)
  assert.equal(bigManager.lastError, bigResult.error)
  await manager.cleanup()
  await bigManager.cleanup()
})
