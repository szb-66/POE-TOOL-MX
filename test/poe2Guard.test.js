import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import {
  gameWindowTitlePriority,
  isExcludedPoe2ProcessName,
  isExcludedPoe2WindowTitle,
  isGameWindowCandidate,
  isGameWindowProcessName,
  isGameWindowTitle
} from '../shared/gameWindowTitles.js'
import {
  detectGameServerMismatch,
  inferGameWindowServer
} from '../shared/gameServerMismatch.js'
import {
  UNSUPPORTED_POE2_ITEM_CODE,
  UNSUPPORTED_POE2_ITEM_MESSAGE,
  detectPoe2ItemText
} from '../shared/poe2ItemDetection.js'
import { selectGameWindowCandidate } from '../electron/modules/system/gameDpi.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { evaluateClipboardItem } from '../electron/modules/item/evaluateClipboardItem.js'
import { parseClipboardToManualSession } from '../electron/modules/crafting/itemClipboardBridge.js'
import { serializeChaosError } from '../electron/modules/chaosRecipe/errors.js'
import { classifyDiagnosticError, classifyDiagnosticStage } from '../src/utils/diagnostics.js'
import { pythonPath } from './helpers/python.js'

const SCRIPTS_DIR = fileURLToPath(new URL('../src/assets/scripts', import.meta.url))

const TICKET_POE2_TW_SCEPTRE = [
  '物品種類: 權杖',
  '稀有度: 稀有',
  '猛攻 衝鋒錘',
  '雜響權杖',
  '--------',
  '精魂: 100',
  '--------',
  '需求: 等級 16',
  '--------',
  '物品等級: 21',
  '--------',
  '賦予技能: 等級 6 骷髏戰士召喚物',
  '--------',
  '{ 前綴 "鈷藍的"(階層：10) — 魔力 }',
  '+17(15-24)最大魔力',
  '{ 後綴 "靈活應變之"(階層：3) — 法術,速度 }',
  '處於你存在範圍中的友方增加9(9-12)%施法速度',
  '{ 後綴 "技巧之"(階層：4) — 攻擊,速度 }',
  '處於你存在範圍中的友方增加5(5-7)%攻擊速度',
  '{ 後綴 "學徒之"(階層：7) — 能力 }',
  '+10(9-12)點智慧'
].join('\r\n')

const POE2_EN_SCEPTRE = [
  'Item Class: Sceptres',
  'Rarity: Rare',
  'Onslaught Maul',
  'Rattling Sceptre',
  '--------',
  'Spirit: 132 (augmented)',
  '--------',
  'Requirements:',
  'Level: 16',
  '--------',
  'Item Level: 21',
  '--------',
  'Grants Skill: Level 6 Skeletal Warrior Minion',
  '--------',
  '+17 to maximum Mana'
].join('\n')

const POE2_CN_CROSSBOW = [
  '物品类别: 战弩',
  '稀有度: 稀有',
  '风暴之弩',
  '精良战弩',
  '--------',
  '装填时间: 0.75 秒',
  '--------',
  '物品等级: 65'
].join('\n')

const POE2_EN_WAYSTONE = [
  'Item Class: Waystones',
  'Rarity: Rare',
  'Blighted Path',
  'Waystone (Tier 15)',
  '--------',
  'Waystone Tier: 15',
  'Waystone Drop Chance: +120% (augmented)',
  '--------',
  'Item Level: 81'
].join('\n')

const POE2_EN_BELT = [
  'Item Class: Belts',
  'Rarity: Rare',
  'Dread Clasp',
  'Rawhide Belt',
  '--------',
  'Charm Slots: 2',
  '--------',
  'Item Level: 55',
  '--------',
  '+40 to maximum Life'
].join('\n')

const POE1_EN_SCEPTRE = [
  'Item Class: Sceptres',
  'Rarity: Rare',
  'Fate Song',
  'Opal Sceptre',
  '--------',
  'One Handed Mace',
  'Physical Damage: 49-73',
  'Critical Strike Chance: 6.50%',
  'Attacks per Second: 1.25',
  '--------',
  'Requirements:',
  'Level: 60',
  'Str: 95',
  'Int: 131',
  '--------',
  'Item Level: 84',
  '--------',
  '40% increased Elemental Damage (implicit)',
  '--------',
  'Grants Level 20 Summon Spectral Wolf Skill',
  '+45 to maximum Mana',
  'Note: ~price 10 chaos Spirit: 100'
].join('\n')

const POE1_EN_ANCIENT_WAYSTONES_JEWEL = [
  'Item Class: Jewels',
  'Rarity: Unique',
  'Ancient Waystones',
  'Crimson Jewel',
  '--------',
  'Item Level: 75',
  '--------',
  '60% reduced Mana Cost of Totem Skills that cast an Aura'
].join('\n')

const POE1_CN_RING = [
  '物品类别: 戒指',
  '稀有度: 稀有',
  '龙之指环',
  '紫晶戒指',
  '--------',
  '需求:',
  '等级: 60',
  '--------',
  '物品等级: 84',
  '--------',
  '+23% 混沌抗性 (implicit)',
  '--------',
  '+75 最大生命',
  '赋予 20 级 幽魂狼 技能'
].join('\n')

function createPriceCheckService(serverId = 'international', localizationStatus = { mode: null, mappingState: 'none', mappingWarning: '' }) {
  const service = new PriceCheckService({
    client: {
      server: {
        id: serverId,
        label: serverId === 'international' ? '国际服' : '国服'
      },
      clearCache() {}
    },
    auth: { getStatus: () => ({ authenticated: true }) },
    catalog: { items: [], stats: [] },
    localizationProvider: () => [],
    localizationRevisionProvider: () => '',
    localizationStatusProvider: () => localizationStatus,
  })
  service.runtime.enabled = true
  return service
}

function runPython(source) {
  const preamble = `import sys\nif ${JSON.stringify(SCRIPTS_DIR)} not in sys.path:\n    sys.path.insert(0, ${JSON.stringify(SCRIPTS_DIR)})\n`
  const result = spawnSync(pythonPath, ['-'], {
    input: preamble + source,
    encoding: 'utf8',
    env: {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8'
    }
  })
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
}

test('PoE 2 窗口标题与进程名全部被排除，PoE 1 合法窗口与进程不受影响', () => {
  const poe2Titles = [
    'Path of Exile 2',
    'PATH OF EXILE 2',
    'Path of Exile 2 - Standard',
    '流放之路：降临',
    '流放之路:降临',
    '流放之路 降临',
    '流放之路：降臨',
    '流放之路2',
    '流放之路 2',
    '流亡黯道2',
    '流亡黯道 2'
  ]
  for (const title of poe2Titles) {
    assert.equal(isExcludedPoe2WindowTitle(title), true, `应识别为 PoE 2 标题: ${title}`)
    assert.equal(gameWindowTitlePriority(title), -1, `应排除 PoE 2 标题: ${title}`)
    assert.equal(isGameWindowTitle(title), false, `isGameWindowTitle 应排除: ${title}`)
    assert.equal(isGameWindowCandidate(title, 'PathOfExile.exe'), false, `isGameWindowCandidate 应排除: ${title}`)
    assert.equal(isGameWindowCandidate(title, 'PathOfExile_x64.exe'), false, `isGameWindowCandidate 应排除: ${title}`)
  }

  const poe2Processes = [
    'PathOfExile2.exe',
    'PathOfExile2_x64.exe',
    'PathOfExile2Steam.exe',
    'PathOfExile2_x64Steam.exe',
    'PathOfExile2_KG.exe',
    'PathOfExile2_x64_KG.exe',
    'D:\\Games\\Path of Exile 2\\PathOfExile2Steam.exe'
  ]
  for (const proc of poe2Processes) {
    assert.equal(isExcludedPoe2ProcessName(proc), true, `应识别为 PoE 2 进程: ${proc}`)
    assert.equal(isGameWindowProcessName(proc), false, `isGameWindowProcessName 应排除: ${proc}`)
    assert.equal(isGameWindowProcessName(proc, ['PathOfExile.exe', proc]), false, `即使配置在白名单内也应排除 PoE 2 进程: ${proc}`)
    assert.equal(isGameWindowCandidate('Path of Exile', proc), false, `isGameWindowCandidate 应排除 PoE 2 进程: ${proc}`)
  }

  const poe1Titles = [
    'Path of Exile',
    'Path of Exile - 3.30.0',
    '流放之路',
    '流放之路 S28',
    '流放之路 3.26'
  ]
  const poe1Processes = [
    'PathOfExile.exe',
    'PathOfExile_x64.exe',
    'PathOfExileSteam.exe',
    'PathOfExile_x64Steam.exe',
    'PathOfExileEGS.exe',
    'PathOfExile_x64EGS.exe'
  ]
  for (const title of poe1Titles) {
    assert.equal(isExcludedPoe2WindowTitle(title), false, `不应误杀 PoE 1 标题: ${title}`)
    assert.equal(isGameWindowTitle(title), true, `应匹配 PoE 1 标题: ${title}`)
  }
  for (const proc of poe1Processes) {
    assert.equal(isExcludedPoe2ProcessName(proc), false, `不应误杀 PoE 1 进程: ${proc}`)
    assert.equal(isGameWindowProcessName(proc), true, `应匹配 PoE 1 进程: ${proc}`)
    assert.equal(isGameWindowCandidate('Path of Exile', proc), true, `应匹配 PoE 1 窗口组合: ${proc}`)
  }

  const selected = selectGameWindowCandidate([
    { title: 'Path of Exile 2', processName: 'PathOfExile_x64.exe', foreground: true, area: 2560 * 1440 },
    { title: '流放之路：降临', processName: 'PathOfExile2_KG.exe', foreground: true, area: 2560 * 1440 },
    { title: 'Path of Exile', processName: 'PathOfExileSteam.exe', foreground: false, area: 1920 * 1080 }
  ])
  assert.equal(selected?.title, 'Path of Exile')
  assert.equal(selected?.processName, 'PathOfExileSteam.exe')

  assert.equal(selectGameWindowCandidate([
    { title: 'Path of Exile 2', processName: 'PathOfExile_x64.exe', foreground: true, area: 2560 * 1440 }
  ]), null)
})

test('运行 PoE 2 客户端时不误报 serverMismatch', () => {
  const poe2Candidates = [
    {
      title: 'Path of Exile 2',
      processName: 'PathOfExile_x64.exe',
      executablePath: 'D:\\流放之路2\\PathOfExile_x64.exe',
      foreground: true,
      area: 2560 * 1440
    },
    {
      title: '流放之路：降临',
      processName: 'PathOfExile_x64.exe',
      executablePath: 'D:\\WeGameApps\\rail_apps\\流放之路：降临\\PathOfExile_x64.exe',
      foreground: true,
      area: 2560 * 1440
    },
    {
      title: 'Path of Exile 2',
      processName: 'PathOfExile2Steam.exe',
      executablePath: 'C:\\Steam\\steamapps\\common\\Path of Exile 2\\PathOfExile2Steam.exe',
      foreground: true,
      area: 2560 * 1440
    },
    {
      title: 'Path of Exile',
      processName: 'PathOfExile.exe',
      executablePath: 'D:\\Games\\Path of Exile 2\\PathOfExile.exe',
      foreground: true,
      area: 1920 * 1080
    }
  ]

  for (const candidate of poe2Candidates) {
    assert.equal(inferGameWindowServer(candidate), null, `PoE 2 窗口不应推断为 PoE 1 区服: ${candidate.title}`)
    assert.equal(detectGameServerMismatch({ currentServerId: 'international', candidates: [candidate] }).mismatch, false)
    assert.equal(detectGameServerMismatch({ currentServerId: 'cn', candidates: [candidate] }).mismatch, false)
  }
})

test('Python 前台监视、查价复制与脚本窗口匹配均排除 PoE 2 并保留 PoE 1', () => {
  const output = runPython(`
import json
import poe_runtime_common as common
import price_copy_helper as helper
import chaos_recipe_pick_template as chaos
import stash_tab_selector as stash

poe2_titles = [
    "Path of Exile 2",
    "流放之路：降临",
    "流放之路:降临",
    "流放之路2",
    "流放之路 2",
    "流亡黯道2",
    "流亡黯道 2",
]
poe1_titles = ["Path of Exile", "流放之路", "流放之路 S28"]

def check_copy(title, proc):
    return helper.check_foreground_status(
        current_elevated=True,
        get_foreground_hwnd=lambda: 1001,
        get_title=lambda _h: title,
        get_pid=lambda _h: 4242,
        get_process_name=lambda _p: proc,
        check_elevated=lambda _p: False,
        get_targets=lambda: (common.GAME_WINDOW_TITLES, common.GAME_WINDOW_PROCESS_NAMES),
    )

print(json.dumps({
    "common_poe2_titles": [common.game_window_title_priority(t) for t in poe2_titles],
    "common_poe1_titles": [common.game_window_title_priority(t) for t in poe1_titles],
    "common_poe2_procs": [common.is_excluded_poe2_process_name(p) for p in ["PathOfExile2.exe", "PathOfExile2_x64Steam.exe", "PathOfExile2_KG.exe"]],
    "common_poe1_procs": [common.is_excluded_poe2_process_name(p) for p in ["PathOfExile.exe", "PathOfExile_x64Steam.exe"]],
    "copy_poe2_title": check_copy("Path of Exile 2", "PathOfExile.exe"),
    "copy_poe2_cn_title": check_copy("流放之路：降临", "PathOfExile_x64.exe"),
    "copy_poe2_proc": check_copy("Path of Exile", "PathOfExile2Steam.exe"),
    "copy_poe1_ok": check_copy("Path of Exile", "PathOfExileSteam.exe"),
    "chaos_poe2": chaos.game_window_title_priority("Path of Exile 2"),
    "chaos_poe1": chaos.game_window_title_priority("流放之路"),
    "stash_poe2": stash.game_window_title_priority("流放之路：降临"),
    "stash_poe1": stash.game_window_title_priority("Path of Exile"),
}))
`)

  assert.deepEqual(output.common_poe2_titles, [-1, -1, -1, -1, -1, -1, -1])
  assert.ok(output.common_poe1_titles.every(priority => priority >= 0))
  assert.deepEqual(output.common_poe2_procs, [true, true, true])
  assert.deepEqual(output.common_poe1_procs, [false, false])
  assert.equal(output.copy_poe2_title, 23)
  assert.equal(output.copy_poe2_cn_title, 23)
  assert.equal(output.copy_poe2_proc, 23)
  assert.equal(output.copy_poe1_ok, 0)
  assert.equal(output.chaos_poe2, -1)
  assert.ok(output.chaos_poe1 >= 0)
  assert.equal(output.stash_poe2, -1)
  assert.ok(output.stash_poe1 >= 0)
})

test('PoE 2 繁/简/英物品文本在查价与解析前被精准拦截，PoE 1 样本零误伤', () => {
  assert.equal(detectPoe2ItemText(TICKET_POE2_TW_SCEPTRE)?.matched, true)
  assert.equal(detectPoe2ItemText(POE2_EN_SCEPTRE)?.matched, true)
  assert.equal(detectPoe2ItemText(POE2_CN_CROSSBOW)?.matched, true)
  assert.equal(detectPoe2ItemText(POE2_EN_WAYSTONE)?.matched, true)
  assert.equal(detectPoe2ItemText(POE2_EN_BELT)?.matched, true)

  assert.equal(detectPoe2ItemText(POE1_EN_SCEPTRE), null)
  assert.equal(detectPoe2ItemText(POE1_EN_ANCIENT_WAYSTONES_JEWEL), null)
  assert.equal(detectPoe2ItemText(POE1_CN_RING), null)
  assert.equal(detectPoe2ItemText('Spirit: 100'), null)

  for (const serverId of ['international', 'cn']) {
    const service = createPriceCheckService(serverId)
    for (const sample of [TICKET_POE2_TW_SCEPTRE, POE2_EN_SCEPTRE, POE2_CN_CROSSBOW, POE2_EN_WAYSTONE, POE2_EN_BELT]) {
      let caught = null
      try {
        service.parse(sample)
      } catch (error) {
        caught = error
      }
      assert.ok(caught, `应在 ${serverId} 模式下拦截 PoE 2 物品`)
      assert.equal(caught.code, UNSUPPORTED_POE2_ITEM_CODE)
      assert.equal(caught.message, UNSUPPORTED_POE2_ITEM_MESSAGE)
      assert.equal(serializeChaosError(caught).code, UNSUPPORTED_POE2_ITEM_CODE)
    }
  }

  const runtime = new LocalizationRuntime({
    serverId: 'international',
    entries: () => [],
    revision: () => '',
    status: () => ({ mode: null, mappingState: 'none', mappingWarning: '' })
  })
  assert.throws(
    () => runtime.parseItem(TICKET_POE2_TW_SCEPTRE, ''),
    error => error?.code === UNSUPPORTED_POE2_ITEM_CODE && error.message === UNSUPPORTED_POE2_ITEM_MESSAGE
  )

  const evaluated = evaluateClipboardItem({ clipboardText: TICKET_POE2_TW_SCEPTRE })
  assert.equal(evaluated.notifyOverlay, false)
  assert.equal(evaluated.result.errorCode, UNSUPPORTED_POE2_ITEM_CODE)
  assert.equal(evaluated.result.error, UNSUPPORTED_POE2_ITEM_MESSAGE)

  assert.throws(
    () => parseClipboardToManualSession({}, TICKET_POE2_TW_SCEPTRE),
    error => error?.code === UNSUPPORTED_POE2_ITEM_CODE && error.message === UNSUPPORTED_POE2_ITEM_MESSAGE
  )
})

test('PoE 2 拦截错误在前端诊断与查价浮层中的归类正确且不引导无效上报', () => {
  const err = { code: UNSUPPORTED_POE2_ITEM_CODE, message: UNSUPPORTED_POE2_ITEM_MESSAGE }
  assert.equal(classifyDiagnosticError(err, 'request_failed'), 'invalid_configuration')
  assert.equal(classifyDiagnosticStage(err, 'query'), 'parsing')

  const overlay = readFileSync(new URL('../src/domains/priceCheck/PriceCheckOverlayView.vue', import.meta.url), 'utf8')
  assert.match(overlay, /NON_REPORTABLE_ERROR_CODES[\s\S]*UNSUPPORTED_POE2_ITEM/)
})

test('Item 814：PoE 2 常规头盔/防具（先祖冠冕/冠冕/劫掠者之帽 北极熊之、单行需求、符文插槽 S、符文结界、符文/亵渎词缀与专属类别）全部精准拦截，PoE 1 零误伤', () => {
  const poe2Samples = [
    // 1) PoE 2 中文先祖冠冕（单行需求）
    [
      '物品类别: 头盔',
      '稀有度: 稀有',
      '风暴之冠',
      '先祖冠冕',
      '--------',
      '能量护盾: 109',
      '--------',
      '需求: 等级 80, 115 智慧',
      '--------',
      '物品等级: 82',
      '--------',
      '+85 最大生命'
    ].join('\n'),
    // 2) PoE 2 中文魔法劫掠者之帽 北极熊之（单行需求 + 符文插槽 S）
    [
      '物品类别: 头盔',
      '稀有度: 魔法',
      '劫掠者之帽 北极熊之',
      '--------',
      '闪避值: 340',
      '--------',
      '需求: 等级 80, 115 敏捷',
      '--------',
      '插槽: S',
      '--------',
      '物品等级: 82',
      '--------',
      '+38% 冰霜抗性'
    ].join('\n'),
    // 3) PoE 2 冠冕 + 符文词缀尾标
    [
      '物品类别: 头盔',
      '稀有度: 稀有',
      '星辉头冠',
      '冠冕',
      '--------',
      '物品等级: 55',
      '--------',
      '+12% 火焰抗性 (符文)'
    ].join('\n'),
    // 4) PoE 2 符文锻造头盔（符文结界）
    [
      '物品类别: 头盔',
      '稀有度: 普通',
      '符文先祖冠冕',
      '--------',
      '能量护盾: 47',
      '符文结界: 240',
      '--------',
      '物品等级: 82'
    ].join('\n'),
    // 5) PoE 2 英文头盔（单行 Requires + Sockets: S S + (desecrated)）
    [
      'Item Class: Helmets',
      'Rarity: Rare',
      'Gale Peak',
      'Ancestral Tiara',
      '--------',
      'Energy Shield: 109',
      '--------',
      'Requires: Level 80, 115 Int',
      '--------',
      'Sockets: S S',
      '--------',
      'Item Level: 82',
      '--------',
      '+35 to Strength (desecrated)'
    ].join('\n'),
    // 6) PoE 2 新增专属类别（轻盾 / 长矛 / 连枷 / 先驱碑牌）
    ['Item Class: Bucklers', 'Rarity: Rare', 'Test', 'Wooden Buckler', '--------', 'Item Level: 50'].join('\n'),
    ['物品类别: 轻盾', '稀有度: 稀有', '测试', '木轻盾', '--------', '物品等级: 50'].join('\n'),
    ['Item Class: Spears', 'Rarity: Normal', 'Hunting Spear', '--------', 'Item Level: 30'].join('\n'),
    ['物品类别: 先驱碑牌', '稀有度: 魔法', '裂隙先驱碑牌', '--------', '物品等级: 78'].join('\n')
  ]

  for (const sample of poe2Samples) {
    assert.equal(detectPoe2ItemText(sample)?.matched, true, `应识别为 PoE 2 物品:\n${sample}`)
    assert.throws(
      () => parseClipboardToManualSession({}, sample),
      (err) => err?.code === UNSUPPORTED_POE2_ITEM_CODE && err?.message === UNSUPPORTED_POE2_ITEM_MESSAGE
    )
  }

  // PoE 1 合法样本零误伤：轻盾底材（物品类别为盾牌）、巫妖之冠、劫盗契约 Requires Demolition、仪式浸血法器
  const poe1SafeSamples = [
    [
      '物品类别: 盾牌',
      '稀有度: 稀有',
      '守护者',
      '帝国轻盾',
      '--------',
      '需求:',
      '等级: 65',
      '敏捷: 159',
      '--------',
      '插槽: G-G-G',
      '--------',
      '物品等级: 84'
    ].join('\n'),
    [
      '物品类别: 头部',
      '稀有度: 魔法',
      '巫妖之冠 北极熊之',
      '--------',
      '能量护盾: 158',
      '--------',
      '需求:',
      '等级: 84',
      '智慧: 224',
      '--------',
      '插槽: B-B-B-B',
      '--------',
      '物品等级: 86',
      '--------',
      '+41% 冰霜抗性'
    ].join('\n'),
    [
      'Item Class: Contracts',
      'Rarity: Rare',
      'Contract: Bunker',
      '--------',
      'Requires Demolition (Level 3)',
      '--------',
      'Item Level: 83'
    ].join('\n'),
    [
      'Item Class: Stackable Currency',
      'Rarity: Currency',
      'Blood-filled Vessel',
      '--------',
      'Stack Size: 1/10'
    ].join('\n')
  ]

  for (const sample of poe1SafeSamples) {
    assert.equal(detectPoe2ItemText(sample), null, `绝不得误判 PoE 1 样本:\n${sample}`)
  }
})
