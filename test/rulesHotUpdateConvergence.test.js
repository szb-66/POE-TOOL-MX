import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pythonPath } from './helpers/python.js'
import {
  ENGINE_API_VERSION,
  buildSignedRulesRelease,
  createEmptyServerCatalogPatch
} from '../shared/analysisRulesProtocol.js'
import { stripItemNameDecorations } from '../shared/itemNameDecoration.js'
import {
  OPTIONAL_ENGINE_EXPORTS,
  REQUIRED_ENGINE_EXPORTS,
  loadSandboxedAnalysisEngine,
  runEngineSmokeCheck
} from '../electron/modules/analysisRules/sandbox.js'
import { AnalysisRulesManager } from '../electron/modules/analysisRules/manager.js'
import { handlePipeParseRequest } from '../electron/modules/python/parsePipe.js'
import { FaustusManager } from '../electron/modules/faustus/manager.js'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { PobExportService } from '../electron/modules/pobExport/service.js'
import { convertInWorker, getWorkerRuntimeMeta } from '../electron/modules/pobExport/workerClient.js'
import { buildFixture as buildPobFixture } from './fixtures/pobExport.js'
import { inflateSync } from 'node:zlib'
import { getServer } from '../shared/serverMode.js'
import { getPobExportPatchSnapshot as getBuiltinPobExportPatchSnapshot } from '../electron/modules/analysisRules/engineEntry.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'

const pythonExe = pythonPath
const scriptsDir = fileURLToPath(new URL('../src/assets/scripts', import.meta.url))
const commonPyPath = path.join(scriptsDir, 'poe_runtime_common.py')
const craftingPyPath = path.join(scriptsDir, 'crafting_template.py')
const mapRollingPyPath = path.join(scriptsDir, 'map_rolling_template.py')
const faustusPyPath = path.join(scriptsDir, 'faustus_market_repricing.py')
const bagPyPath = path.join(scriptsDir, 'bag_auto_stash_template.py')

let cachedBundleCode = null
async function getBundleCode() {
  if (!cachedBundleCode) {
    const built = await bundleAnalysisEngine()
    cachedBundleCode = built.code
  }
  return cachedBundleCode
}

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'poe-rules-convergence-'))
}

function createKeyPair() {
  return generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  })
}

function createReleaseFetch(baseUrl, release) {
  return async (url) => {
    if (url === `${baseUrl}/resources/rules/v1/stable.json`) {
      return {
        ok: true,
        status: 200,
        headers: new Map([['etag', `"${release.envelope.manifest.releaseId}"`]]),
        json: async () => release.envelope
      }
    }
    if (url === `${baseUrl}/resources/rules/objects/${release.envelope.manifest.bundle.sha256}`) {
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        arrayBuffer: async () => release.gzipBytes
      }
    }
    return {
      ok: false,
      status: 404,
      headers: new Map(),
      json: async () => ({}),
      arrayBuffer: async () => new ArrayBuffer(0)
    }
  }
}

function wrapCloudHotfixCode(baseBundleCode) {
  return `${baseBundleCode}
;(function () {
  var baseEngine = globalThis.__ANALYSIS_ENGINE__;
  var hotDecoration = {
    extraDecorationChars: '*※•·‧・◈',
    edgeVariationChars: '\\ufe0e\\ufe0f',
    stripSquareTags: true,
    stripDecoratedParens: true,
    stripFullwidthBracketsForCurrency: true,
    stripPrivateUseArea: true,
    extraLeadingLiterals: ['热更前缀·'],
    extraTrailingLiterals: ['(热更后缀)']
  };
  var hotCustomAliases = { alchemy: ['热更点金'] };
  var hotIntlFallback = { '熱更新崇高石': 'Hotfix Exalted Orb' };
  var hotFaustusAliases = { chaos: ['混沌石', '热更混沌'], divine: ['神圣石'] };

  globalThis.__ANALYSIS_ENGINE__ = Object.assign({}, baseEngine, {
    stripItemNameDecorations: function (value, options) {
      var opts = Object.assign({ rules: hotDecoration }, options || {});
      if (!opts.rules) opts.rules = hotDecoration;
      return baseEngine.stripItemNameDecorations(value, opts);
    },
    evaluateCurrencyIdentity: function (clipboardText, options) {
      var opts = Object.assign({}, options || {}, {
        decorationRules: hotDecoration,
        customAliases: hotCustomAliases
      });
      return baseEngine.evaluateCurrencyIdentity(clipboardText, opts);
    },
    evaluateEssenceIdentity: function (clipboardText, options) {
      var opts = Object.assign({}, options || {}, {
        decorationRules: hotDecoration
      });
      return baseEngine.evaluateEssenceIdentity(clipboardText, opts);
    },
    getPythonRulesSnapshot: function () {
      var snap = baseEngine.getPythonRulesSnapshot();
      return Object.assign({}, snap, {
        decoration: hotDecoration,
        currencyAliases: hotCustomAliases,
        internationalCurrencyFallbackAliases: Object.assign(
          {},
          snap.internationalCurrencyFallbackAliases,
          hotIntlFallback
        ),
        faustusCurrencyAliases: hotFaustusAliases
      });
    }
  });
})();`
}

function wrapLegacyV230Code(baseBundleCode) {
  return `${baseBundleCode}
;(function () {
  var baseEngine = globalThis.__ANALYSIS_ENGINE__;
  var legacy = {};
  var keys = Object.keys(baseEngine);
  var optional = {
    stripItemNameDecorations: true,
    evaluateCurrencyIdentity: true,
    evaluateEssenceIdentity: true,
    getPythonRulesSnapshot: true,
    getPobExportPatchSnapshot: true,
    getPobAdvisorPatchSnapshot: true
  };
  for (var i = 0; i < keys.length; i += 1) {
    if (!optional[keys[i]]) legacy[keys[i]] = baseEngine[keys[i]];
  }
  globalThis.__ANALYSIS_ENGINE__ = legacy;
})();`
}

function runPythonJson(code, inputObj = null) {
  const out = execFileSync(pythonExe, ['-c', code], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    input: inputObj === null ? undefined : JSON.stringify(inputObj)
  })
  return JSON.parse(out.trim())
}

function runPythonWithParsePipe(pythonCode, { analysisRules, env = {} }) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonExe, ['-u', '-c', pythonCode], {
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        POE_PARSE_TRANSPORT: 'pipe',
        ...env
      },
      stdio: ['pipe', 'pipe', 'pipe']
    })

    let stdoutBuffer = ''
    let stderr = ''
    let finalResult = null
    const overlayEvents = []
    const pipeRequests = []

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk
      const lines = stdoutBuffer.split(/\r?\n/)
      stdoutBuffer = lines.pop() || ''
      for (const line of lines) {
        if (line.startsWith('PARSE_REQ ')) {
          pipeRequests.push(JSON.parse(line.slice(10)))
        }
        if (handlePipeParseRequest({
          line,
          analysisRules,
          writeResponse: (payload) => {
            if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
              child.stdin.write(payload, 'utf8')
            }
          },
          onResult: (result) => {
            overlayEvents.push(result)
          }
        })) {
          continue
        }
        if (line.startsWith('TEST_RESULT ')) {
          finalResult = JSON.parse(line.slice('TEST_RESULT '.length))
        }
      }
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Python 退出码 ${code}: ${stderr}`))
        return
      }
      resolve({ finalResult, overlayEvents, pipeRequests, stderr })
    })
  })
}

test('双向兼容性：新规则包保持 ENGINE_API_VERSION=1 及 28 个必需导出，旧版规则包缺失可选导出时不熔断并平滑回退', async () => {
  const baseCode = await getBundleCode()
  const newSandboxed = loadSandboxedAnalysisEngine({ code: baseCode, timeoutMs: 1500 })
  assert.equal(newSandboxed.ENGINE_API_VERSION, ENGINE_API_VERSION)
  assert.equal(REQUIRED_ENGINE_EXPORTS.length, 28)
  for (const name of REQUIRED_ENGINE_EXPORTS) {
    assert.equal(typeof newSandboxed[name], 'function', `缺少必需导出 ${name}`)
  }
  for (const name of OPTIONAL_ENGINE_EXPORTS) {
    assert.equal(typeof newSandboxed[name], 'function', `缺少可选导出 ${name}`)
  }
  assert.equal(runEngineSmokeCheck(newSandboxed).ok, true)

  const userDataDir = createTempDir()
  try {
    const { privateKey, publicKey } = createKeyPair()
    const legacyCode = wrapLegacyV230Code(baseCode)
    const legacyRelease = buildSignedRulesRelease(
      {
        code: legacyCode,
        catalogPatches: {
          cn: createEmptyServerCatalogPatch(),
          international: createEmptyServerCatalogPatch()
        },
        releaseId: '20261205-legacy-v230',
        ruleSeq: 2026120599,
        minAppVersion: '2.2.0',
        gameVersion: '3.30.0',
        notes: '模拟 v2.3.0 旧规则包'
      },
      privateKey
    )
    const baseUrl = 'https://rules.legacy.test'
    const manager = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.3.1',
      baseUrl,
      publicKeyPem: publicKey,
      fetchImpl: createReleaseFetch(baseUrl, legacyRelease),
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.3.1', ruleSeq: 1, gameVersion: '3.30.0' }
    })
    manager.init()
    const status = await manager.checkForUpdates({ manual: true })
    assert.equal(status.source, 'cloud')
    assert.equal(status.status, 'updated')

    // 旧规则包不含 OPTIONAL_ENGINE_EXPORTS，调用 callOptional 不触发熔断，透明回退内置实现
    const currencyCheck = manager.callOptional(
      'evaluateCurrencyIdentity',
      '物品类别: 可堆叠通货\n稀 有 度: 通货\n✿点金石\n--------\n堆叠数量: 12 / 20',
      { currency: 'alchemy', expectedNames: ['点金石'] }
    )
    assert.equal(currencyCheck.matched, true)
    assert.equal(currencyCheck.normalizedName, '点金石')
    assert.equal(currencyCheck.stackSize, 12)

    const pyRules = manager.getPythonRulesSnapshot()
    assert.equal(pyRules.schemaVersion, 1)
    assert.equal(pyRules.decoration.stripPrivateUseArea, true)

    const pobPatch = manager.getPobExportPatchSnapshot()
    const builtinPobPatch = getBuiltinPobExportPatchSnapshot()
    assert.equal(pobPatch.schemaVersion, 1)
    assert.deepEqual(pobPatch.addOrReplaceData, builtinPobPatch.addOrReplaceData)
    assert.deepEqual(pobPatch.stats, builtinPobPatch.stats)
    assert.deepEqual(pobPatch.textReplacements, builtinPobPatch.textReplacements)

    // 仍维持 cloud 状态，未触发熔断
    assert.equal(manager.getStatus().source, 'cloud')
    assert.deepEqual(manager.getStatus().quarantinedReleases, [])
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('PUA 私有区自造图标与受控字面量前后缀在 JS 与 Python 中清洗行为完全一致', () => {
  const customRules = {
    extraDecorationChars: '*※•·‧・◈',
    extraLeadingLiterals: ['热更前缀·'],
    extraTrailingLiterals: ['(热更后缀)']
  }
  const cases = [
    ['\uE001点金石\uE002', true, '点金石'],
    ['◈热更前缀· 点金石 (热更后缀)', true, '点金石'],
    ['猎首【仿品】', false, '猎首【仿品】'],
    ['裂隙碎片(夏乌拉)', true, '裂隙碎片(夏乌拉)']
  ]
  for (const [input, stripFw, expected] of cases) {
    assert.equal(stripItemNameDecorations(input, { stripFullwidthBrackets: stripFw, rules: customRules }), expected)
  }

  const pyRes = runPythonJson(`import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('poe_runtime_common', ${JSON.stringify(commonPyPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
payload = json.load(sys.stdin)
out = [mod.normalized_copied_item_name(text, strip_fullwidth_brackets=fw, decoration_rules=payload['rules']) for text, fw in payload['cases']]
print(json.dumps(out, ensure_ascii=False))`, {
    rules: customRules,
    cases: cases.map(([text, fw]) => [text, fw])
  })
  assert.deepEqual(pyRes, cases.map(([, , expected]) => expected))
})

test('端到端热更收敛：parsePipe 与真实 crafting_template / map_rolling_template 通过管道使用云端热更规则且不污染浮窗', async () => {
  const userDataDir = createTempDir()
  try {
    const { privateKey, publicKey } = createKeyPair()
    const baseCode = await getBundleCode()
    const hotfixRelease = buildSignedRulesRelease(
      {
        code: wrapCloudHotfixCode(baseCode),
        catalogPatches: {
          cn: createEmptyServerCatalogPatch(),
          international: createEmptyServerCatalogPatch()
        },
        releaseId: '20261205-hotfix-pipe',
        ruleSeq: 2026120588,
        minAppVersion: '2.2.0',
        gameVersion: '3.30.0',
        notes: '测试全链路热更收敛'
      },
      privateKey
    )
    const baseUrl = 'https://rules.hotfix.test'
    const manager = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.3.1',
      baseUrl,
      publicKeyPem: publicKey,
      fetchImpl: createReleaseFetch(baseUrl, hotfixRelease),
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.3.1', ruleSeq: 1, gameVersion: '3.30.0' }
    })
    manager.init()
    const status = await manager.checkForUpdates({ manual: true })
    assert.equal(status.source, 'cloud')

    // 1. 直接验证 parsePipe 对 currency_identity / essence_identity 走云端热更引擎且 notifyOverlay=false
    const pipeReplies = []
    let overlayNotified = 0
    for (const req of [
      { kind: 'currency_identity', requestId: 1, currency: 'alchemy', clipboard: '物品类别: 可堆叠通货\n稀 有 度: 通货\n◈点金石\n--------\n堆叠数量: 77 / 20', expectedNames: ['点金石'] },
      { kind: 'currency_identity', requestId: 2, currency: 'alchemy', clipboard: '物品类别: 可堆叠通货\n稀 有 度: 通货\n热更点金\n--------\n堆叠数量: 5 / 20', expectedNames: ['点金石'] },
      { kind: 'currency_identity', requestId: 3, currency: 'alchemy', clipboard: '物品类别: 可堆叠通货\n稀 有 度: 通货\n✿点金石碎片\n--------\n堆叠数量: 5 / 20', expectedNames: ['点金石'] },
      { kind: 'currency_identity', requestId: 4, currency: 'chaos', clipboard: '物品类别: 可堆叠通货\n稀 有 度: 通货\n◆加密混沌石\n--------\n堆叠数量: 5 / 20', expectedNames: ['混沌石'] },
      { kind: 'essence_identity', requestId: 5, itemLanguage: 'zh-CN', clipboard: '物品类别: 可堆叠通货\n稀 有 度: 通货\n◈贪婪之破空精华\n--------\n堆叠数量: 9 / 9' }
    ]) {
      const handled = handlePipeParseRequest({
        line: `PARSE_REQ ${JSON.stringify(req)}`,
        analysisRules: manager,
        writeResponse: (payload) => pipeReplies.push(JSON.parse(payload.slice('PARSE_RES '.length))),
        onResult: () => { overlayNotified += 1 }
      })
      assert.equal(handled, true)
    }
    assert.equal(overlayNotified, 0)
    assert.equal(pipeReplies[0].matched, true)
    assert.equal(pipeReplies[0].normalizedName, '点金石')
    assert.equal(pipeReplies[0].stackSize, 77)
    assert.equal(pipeReplies[1].matched, true)
    assert.equal(pipeReplies[2].matched, false)
    assert.equal(pipeReplies[3].matched, false)
    assert.equal(pipeReplies[4].matched, true)
    assert.equal(pipeReplies[4].normalizedName, '贪婪之破空精华')

    // 2. 真实 crafting_template.py 在 POE_PARSE_TRANSPORT=pipe 下走主进程热更规则
    const craftingRun = await runPythonWithParsePipe(`import importlib.util, json, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('crafting_template', ${JSON.stringify(craftingPyPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.is_running = True
mod.crafting_kind = 'essence'
mod.item_language = 'zh-CN'
mod.currency_positions = {'alchemy': {'x': 100, 'y': 100}, 'chaos': {'x': 120, 'y': 100}}
mod.action_position = {'x': 200, 'y': 200}
mod.required_currency_types = ['alchemy']
mod.currency_expected_names = {'alchemy': ['点金石'], 'chaos': ['混沌石']}
mod.python_rules = {}
mod.move_mouse = lambda x, y: True
mod.play_error_sound = lambda: None
mod.release_all_keys = lambda: None
seq = [0]
mod.GetClipboardSequenceNumber = lambda: seq[0]
clips = []
mod.pyperclip = types.SimpleNamespace(paste=lambda: '')
def fake_copy(before_seq, before_text, allow_unchanged_text=False):
    seq[0] += 1
    return clips.pop(0)
mod.send_copy_command = fake_copy

# 全部用云端热更新增的 ◈ 符号、热更前缀、热更别名，且本地 python_rules 为空，证明真正走了主进程热更沙箱
clips[:] = [
    '物品类别: 可堆叠通货\\n稀 有 度: 通货\\n◈点金石\\n--------\\n堆叠数量: 18 / 20',
    '物品类别: 可堆叠通货\\n稀 有 度: 通货\\n热更前缀· 点金石 (热更后缀)\\n--------\\n堆叠数量: 12 / 20',
    '物品类别: 可堆叠通货\\n稀 有 度: 通货\\n✿点金石碎片\\n--------\\n堆叠数量: 5 / 20',
    '物品类别: 可堆叠通货\\n稀 有 度: 通货\\n◆加密混沌石\\n--------\\n堆叠数量: 5 / 20',
    '物品类别: 可堆叠通货\\n稀 有 度: 通货\\n热更点金\\n--------\\n堆叠数量: 3 / 20',
    '物品类别: 可堆叠通货\\n稀 有 度: 通货\\n◈贪婪之破空精华\\n--------\\n堆叠数量: 7 / 9',
    '物品类别: 可堆叠通货\\n稀 有 度: 通货\\n热更前缀· 贪婪之破空精华\\n--------\\n堆叠数量: 6 / 9',
]

preflight_ok = mod.preflight_required_currencies()
avail_ok = mod.verify_currency_available('alchemy')
avail_reject_shard = mod.verify_currency_available('alchemy')
avail_reject_veiled = mod.verify_currency_available('chaos')
quick_probe_ok = mod._quick_probe_currency_at_position('alchemy')
essence_preflight_ok = mod.preflight_specialized_action()
essence_avail_ok = mod.verify_specialized_essence_available()

print('TEST_RESULT ' + json.dumps({
    'preflight_ok': preflight_ok,
    'avail_ok': avail_ok,
    'avail_reject_shard': avail_reject_shard,
    'avail_reject_veiled': avail_reject_veiled,
    'quick_probe_ok': quick_probe_ok,
    'essence_preflight_ok': essence_preflight_ok,
    'essence_name': mod.specialized_essence_name,
    'essence_avail_ok': essence_avail_ok,
}, ensure_ascii=False), flush=True)
`, { analysisRules: manager })

    assert.equal(craftingRun.overlayEvents.length, 0)
    assert.equal(craftingRun.pipeRequests.length, 7)
    assert.equal(craftingRun.finalResult.preflight_ok, true)
    assert.equal(craftingRun.finalResult.avail_ok.available, true)
    assert.equal(craftingRun.finalResult.avail_ok.remaining, 12)
    assert.equal(craftingRun.finalResult.avail_reject_shard.depleted, true)
    assert.equal(craftingRun.finalResult.avail_reject_veiled.depleted, true)
    assert.equal(craftingRun.finalResult.quick_probe_ok, true)
    assert.equal(craftingRun.finalResult.essence_preflight_ok, true)
    assert.equal(craftingRun.finalResult.essence_name, '贪婪之破空精华')
    assert.equal(craftingRun.finalResult.essence_avail_ok.available, true)
    assert.equal(craftingRun.finalResult.essence_avail_ok.remaining, 6)

    // 3. 真实 map_rolling_template.py 在 POE_PARSE_TRANSPORT=pipe 下走主进程热更规则
    const mapRun = await runPythonWithParsePipe(`import importlib.util, json, sys, types
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('map_rolling_template', ${JSON.stringify(mapRollingPyPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.is_running = True
mod.currency_positions = {'alchemy': {'x': 100, 'y': 100}, 'chaos': {'x': 120, 'y': 100}}
mod.required_currency_types = ['alchemy']
mod.currency_expected_names = {'alchemy': ['点金石'], 'chaos': ['混沌石']}
mod.python_rules = {}
mod.move_mouse = lambda x, y: True
mod.play_error_sound = lambda: None
mod.release_all_keys = lambda: None
seq = [0]
mod.GetClipboardSequenceNumber = lambda: seq[0]
clips = []
mod.pyperclip = types.SimpleNamespace(paste=lambda: '')
def fake_copy(before_seq, before_text, allow_unchanged_text=False):
    seq[0] += 1
    return clips.pop(0)
mod.send_copy_command = fake_copy

clips[:] = [
    '物品类别: 可堆叠通货\\n稀 有 度: 通货\\n◈点金石\\n--------\\n堆叠数量: 40 / 20',
    '物品类别: 可堆叠通货\\n稀 有 度: 通货\\n热更点金\\n--------\\n堆叠数量: 39 / 20',
    '物品类别: 可堆叠通货\\n稀 有 度: 通货\\n◆混沌石碎片\\n--------\\n堆叠数量: 12 / 20',
    '物品类别: 可堆叠通货\\n稀 有 度: 通货\\n热更前缀· 点金石\\n--------\\n堆叠数量: 38 / 20',
]

preflight_ok = mod.preflight_required_currencies()
avail_ok = mod.verify_currency_available('alchemy')
avail_reject_shard = mod.verify_currency_available('chaos')
quick_probe_ok = mod._quick_probe_currency_at_position('alchemy')

print('TEST_RESULT ' + json.dumps({
    'preflight_ok': preflight_ok,
    'avail_ok': avail_ok,
    'avail_reject_shard': avail_reject_shard,
    'quick_probe_ok': quick_probe_ok,
}, ensure_ascii=False), flush=True)
`, { analysisRules: manager })

    assert.equal(mapRun.overlayEvents.length, 0)
    assert.equal(mapRun.pipeRequests.length, 4)
    assert.equal(mapRun.finalResult.preflight_ok, true)
    assert.equal(mapRun.finalResult.avail_ok.available, true)
    assert.equal(mapRun.finalResult.avail_ok.remaining, 39)
    assert.equal(mapRun.finalResult.avail_reject_shard.depleted, true)
    assert.equal(mapRun.finalResult.quick_probe_ok, true)
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('端到端热更收敛：浮士德改价、LocalizationRuntime 与背包自动入库零重启消费最新云端规则快照', async () => {
  const userDataDir = createTempDir()
  try {
    const { privateKey, publicKey } = createKeyPair()
    const baseCode = await getBundleCode()
    const hotfixRelease = buildSignedRulesRelease(
      {
        code: wrapCloudHotfixCode(baseCode),
        catalogPatches: {
          cn: createEmptyServerCatalogPatch(),
          international: createEmptyServerCatalogPatch()
        },
        releaseId: '20261205-hotfix-snapshot',
        ruleSeq: 2026120589,
        minAppVersion: '2.2.0',
        gameVersion: '3.30.0',
        notes: '测试声明式快照零重启刷新'
      },
      privateKey
    )
    const baseUrl = 'https://rules.snapshot.test'
    const manager = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.3.1',
      baseUrl,
      publicKeyPem: publicKey,
      fetchImpl: createReleaseFetch(baseUrl, hotfixRelease),
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.3.1', ruleSeq: 1, gameVersion: '3.30.0' }
    })
    manager.init()

    const faustus = new FaustusManager({
      server: getServer('cn'),
      fileSystem: { existsSync: () => true },
      analysisRules: manager
    })
    const locRuntime = new LocalizationRuntime({
      serverId: 'international',
      revision: () => 'rev-1',
      entries: () => [],
      analysisRules: manager
    })

    // 热更前：默认快照不含 '热更混沌' 与 '熱更新崇高石'
    const beforeFaustus = faustus.internalRuntimeConfig({})
    assert.deepEqual(beforeFaustus.runtime_language.currencies.chaos, ['混沌石'])
    const beforeLoc = locRuntime.snapshot()
    assert.equal(beforeLoc.pythonRules.internationalCurrencyFallbackAliases['熱更新崇高石'], undefined)

    // 触发热更新（无需重启任何 manager/runtime）
    const status = await manager.checkForUpdates({ manual: true })
    assert.equal(status.source, 'cloud')

    // 热更后：自动刷新为最新规则快照
    const afterFaustus = faustus.internalRuntimeConfig({})
    assert.ok(afterFaustus.runtime_language.currencies.chaos.includes('热更混沌'))
    assert.ok(afterFaustus.runtime_language.decorationRules.extraDecorationChars.includes('◈'))

    const afterLoc = locRuntime.snapshot()
    assert.equal(afterLoc.pythonRules.internationalCurrencyFallbackAliases['熱更新崇高石'], 'Hotfix Exalted Orb')
    assert.ok(afterLoc.pythonRules.decoration.extraDecorationChars.includes('◈'))

    // 真实 faustus_market_repricing.py 使用热更快照识别新装饰符与新币种别名，且保留【仿品】
    const faustusPyResult = runPythonJson(`import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('faustus_market_repricing', ${JSON.stringify(faustusPyPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
lang = json.load(sys.stdin)['runtime_language']
cands = [
    {'text': '◈混沌石', 'score': 0.99, 'box': [[0,0],[10,0],[10,10],[0,10]]},
    {'text': '热更混沌', 'score': 0.99, 'box': [[0,20],[10,20],[10,30],[0,30]]},
    {'text': '热更前缀· 神圣石 (热更后缀)', 'score': 0.99, 'box': [[0,40],[10,40],[10,50],[0,50]]},
    {'text': '◆加密混沌石', 'score': 0.99, 'box': [[0,60],[10,60],[10,70],[0,70]]},
]
currency_header = mod.parse_item_header(
    '物品类别: 可堆叠通货\\n稀 有 度: 通货\\n◈神圣石\\n--------',
    decoration_rules=lang.get('decorationRules')
)
replica_header = mod.parse_item_header(
    '物品类别: 腰带\\n稀 有 度: 传奇\\n猎首【仿品】\\n皮革腰带\\n--------',
    decoration_rules=lang.get('decorationRules')
)
print(json.dumps({
    'dropdown': mod.find_dropdown_currencies(cands, language=lang),
    'chaos_alias': mod.select_unique_currency([cands[1], cands[3]], language=lang),
    'divine_literal': mod.select_unique_currency([cands[2], cands[3]], language=lang),
    'currency_header': currency_header,
    'replica_header': replica_header,
}, ensure_ascii=False))`, afterFaustus)

    assert.deepEqual(faustusPyResult.dropdown, ['chaos', 'divine'])
    assert.equal(faustusPyResult.chaos_alias, 'chaos')
    assert.equal(faustusPyResult.divine_literal, 'divine')
    assert.equal(faustusPyResult.currency_header.name, '神圣石')
    assert.equal(faustusPyResult.replica_header.name, '猎首【仿品】')

    // 真实 bag_auto_stash_template.py 消费热更快照：国服通货清洗 + 黑名单双轨保护 + 非通货保留【仿品】 + 国际服新赛季兜底通货别名
    const bagPyResult = runPythonJson(`import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('bag_auto_stash_template', ${JSON.stringify(bagPyPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
payload = json.load(sys.stdin)

# 国服模式
mod.apply_runtime_localization_snapshot({'pythonRules': payload['pythonRules']})
cn_divine = mod.parse_item_header('物品类别: 可堆叠通货\\n稀 有 度: 通货\\n◈【T0】神圣石\\n--------\\n堆叠数量: 2 / 20')
cn_replica = mod.parse_item_header('物品类别: 腰带\\n稀 有 度: 传奇\\n猎首【仿品】\\n皮革腰带\\n--------\\n物品等级: 85')
bl_clean = mod.find_blacklist_match(cn_divine, [{'field': 'name', 'keyword': '神圣石', 'matchMode': 'exact', 'enabled': True}])
bl_raw = mod.find_blacklist_match(cn_divine, [{'field': 'name', 'keyword': '◈', 'matchMode': 'contains', 'enabled': True}])

# 国际服模式
mod.apply_runtime_localization_snapshot({'localizationSnapshot': payload['intlSnapshot']})
intl_hotfix_orb = mod.parse_item_header('Item Class: Stackable Currency\\nRarity: Currency\\n◈熱更新崇高石\\n--------\\nStack Size: 1 / 20')

print(json.dumps({
    'cn_divine': cn_divine,
    'cn_replica': cn_replica,
    'bl_clean': bool(bl_clean),
    'bl_raw': bool(bl_raw),
    'intl_hotfix_orb': intl_hotfix_orb,
}, ensure_ascii=False))`, {
      pythonRules: afterLoc.pythonRules,
      intlSnapshot: afterLoc
    })

    assert.equal(bagPyResult.cn_divine.name, '神圣石')
    assert.equal(bagPyResult.cn_divine.originalHeader.name, '◈【T0】神圣石')
    assert.equal(bagPyResult.cn_replica.name, '猎首【仿品】')
    assert.equal(bagPyResult.bl_clean, true)
    assert.equal(bagPyResult.bl_raw, true)
    assert.equal(bagPyResult.intl_hotfix_orb.name, 'Hotfix Exalted Orb')
    assert.equal(bagPyResult.intl_hotfix_orb.unresolvedLocalizedName, undefined)

    locRuntime.dispose()
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('云端 analysisRules 下发 PoB 导出增量补丁：PobExportService 无需修改本地静态词库即可识别新传奇与新词缀并命中 Worker 缓存', async () => {
  const baseCode = await getBundleCode()
  const hotCode = `${baseCode}
;(function () {
  var baseEngine = globalThis.__ANALYSIS_ENGINE__;
  globalThis.__ANALYSIS_ENGINE__ = Object.assign({}, baseEngine, {
    getPobExportPatchSnapshot: function () {
      return {
        schemaVersion: 1,
        addOrReplaceData: {
          weapons: [
            {
              zh: '刺眼钩',
              en: 'Eye Gouger',
              uniques: [
                { zh: '云端热更虚构传奇爪', en: 'Cloud Hotfix Fictional Claw' }
              ]
            }
          ]
        },
        stats: [
          { zh: '云端热更虚构词缀使最大能量护盾提高 {0}%', en: '{0}% increased maximum Energy Shield' }
        ],
        textReplacements: [
          { from: '云端热更简写护盾', to: '云端热更虚构词缀使最大能量护盾提高' }
        ]
      };
    }
  });
})();`

  const userDataDir = createTempDir()
  try {
    const { privateKey, publicKey } = createKeyPair()
    const release = buildSignedRulesRelease(
      {
        code: hotCode,
        catalogPatches: {
          cn: createEmptyServerCatalogPatch(),
          international: createEmptyServerCatalogPatch()
        },
        releaseId: '20261219-pob-hotfix-test',
        ruleSeq: 2026121901,
        minAppVersion: '2.2.0',
        gameVersion: '3.30.0',
        notes: '单测：云端热更 PoB 导出新传奇与词缀'
      },
      privateKey
    )
    const baseUrl = 'https://rules.pob-hotfix.test'
    const manager = new AnalysisRulesManager({
      userDataDir,
      appVersion: '2.6.2',
      baseUrl,
      publicKeyPem: publicKey,
      fetchImpl: createReleaseFetch(baseUrl, release),
      builtinMeta: { engineApiVersion: 1, releaseId: 'builtin-2.6.2', ruleSeq: 1, gameVersion: '3.30.0' }
    })
    manager.init()

    const fixture = buildPobFixture()
    fixture.items.items.push({
      id: 'cloud-hotfix-claw',
      frameType: 3,
      name: '云端热更虚构传奇爪',
      baseType: '刺眼钩',
      typeLine: '刺眼钩',
      ilvl: 86,
      inventoryId: 'Weapon2',
      explicitMods: [
        '云端热更虚构词缀使最大能量护盾提高 33%',
        '云端热更简写护盾 12%'
      ]
    })

    const request = async (_session, url) => {
      if (url.endsWith('get-characters')) return [{ name: '测试角色', league: '测试赛季', level: 90, class: 'Occultist', realm: 'pc' }]
      if (url.endsWith('get-items')) return fixture.items
      if (url.endsWith('get-passive-skills')) return fixture.passiveSkills
      throw new Error(`unexpected url: ${url}`)
    }
    const auth = { getStatus: () => ({ authenticated: true, accountName: 'fixture-self' }), subscribe: () => () => {} }
    const service = new PobExportService({
      auth,
      session: {},
      request,
      convert: convertInWorker,
      server: getServer('cn'),
      analysisRules: manager
    })

    // 未更新云端规则前，内置空补丁无法识别该虚构新传奇，导出被阻断
    await assert.rejects(
      () => service.exportBuild({ source: 'self', character: '测试角色', league: '测试赛季' }),
      err => err.code === 'CONVERSION_FAILED' && err.details.warnings.some(w => w.includes('云端热更虚构传奇爪'))
    )

    // 热更云端规则后，不修改本地 compatibility.json 即可成功导出
    const status = await manager.checkForUpdates({ manual: true })
    assert.equal(status.source, 'cloud')
    assert.equal(status.status, 'updated')

    const exported1 = await service.exportBuild({ source: 'self', character: '测试角色', league: '测试赛季' })
    assert.deepEqual(exported1.warnings, [])
    const xml1 = inflateSync(Buffer.from(exported1.code.replace(/-/g, '+').replace(/_/g, '/'), 'base64')).toString('utf8')
    assert.match(xml1, /Cloud Hotfix Fictional Claw\nEye Gouger/)
    assert.match(xml1, /33% increased maximum Energy Shield/)
    assert.match(xml1, /12% increased maximum Energy Shield/)

    const meta1 = await getWorkerRuntimeMeta()
    const exported2 = await service.exportBuild({ source: 'self', character: '测试角色', league: '测试赛季' })
    assert.deepEqual(exported2.warnings, [])
    const meta2 = await getWorkerRuntimeMeta()
    assert.equal(meta2.buildCount, meta1.buildCount)
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})
