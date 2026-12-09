#!/usr/bin/env node
import { generateKeyPairSync, createPublicKey } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import {
  buildSignedRulesRelease,
  decodeRulesBundle,
  normalizeCatalogPatches,
  verifyRulesEnvelope
} from '../../shared/analysisRulesProtocol.js'
import * as builtinEngine from '../../electron/modules/analysisRules/engineEntry.js'
import { loadSandboxedAnalysisEngine, runEngineSmokeCheck } from '../../electron/modules/analysisRules/sandbox.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..')
const ENTRY_PATH = path.join(repoRoot, 'electron', 'modules', 'analysisRules', 'engineEntry.js')
const PATCHES_PATH = path.join(repoRoot, 'electron', 'modules', 'analysisRules', 'catalogPatches.json')
const BUILTIN_META_PATH = path.join(repoRoot, 'electron', 'modules', 'analysisRules', 'builtinMeta.json')
const PACKAGE_JSON_PATH = path.join(repoRoot, 'package.json')
const DEFAULT_PRIVATE_KEY_PATH = path.join(os.homedir(), '.poe-helper-keys', 'analysis-rules-private.pem')
const DIST_DIR = path.join(repoRoot, 'dist-rules')

const OPENCC_SHIM_SOURCE = `
const identity = (value) => String(value ?? '');
export function createOpenccService() {
  return {
    getConverter({ from = 'tw', to = 'cn' } = {}) {
      return (value) => {
        const fn = globalThis.__ANALYSIS_HOST__?.toSimplifiedChinese;
        return typeof fn === 'function' ? String(fn(String(value ?? ''), { from, to })) : identity(value);
      };
    },
    toSimplifiedChinese(value, options = {}) {
      const fn = globalThis.__ANALYSIS_HOST__?.toSimplifiedChinese;
      return typeof fn === 'function' ? String(fn(String(value ?? ''), options)) : identity(value);
    }
  };
}
export function getSimplifiedConverter(options = {}) {
  return createOpenccService().getConverter(options);
}
export function toSimplifiedChinese(value, options = {}) {
  const fn = globalThis.__ANALYSIS_HOST__?.toSimplifiedChinese;
  return typeof fn === 'function' ? String(fn(String(value ?? ''), options)) : identity(value);
}
`

const CROSS_SERVER_MAP_SHIM_SOURCE = `
function cleanEffectPattern(text = '') {
  return String(text || '')
    .replace(/\\(?[+\\-]?\\d+(?:\\.\\d+)?\\s*[—–-]\\s*[+\\-]?\\d+(?:\\.\\d+)?\\)?/g, '#')
    .replace(/[+\\-]?\\d+(?:\\.\\d+)?/g, '#')
    .replace(/#+/g, '#')
    .trim();
}
export function expandAffixPatternsForMatching(condition) {
  if (!condition || typeof condition !== 'object') return [];
  const fn = globalThis.__ANALYSIS_HOST__?.expandAffixPatternsForMatching;
  if (typeof fn === 'function') return fn(condition);
  const out = new Set();
  for (const raw of [condition.effectPattern, condition.canonicalPattern].filter(Boolean)) {
    out.add(raw);
    const cleaned = cleanEffectPattern(raw);
    if (cleaned) out.add(cleaned);
  }
  return [...out].filter(Boolean);
}
export function expandEldritchPatternsForMatching(target) {
  if (!target || typeof target !== 'object') return [];
  const fn = globalThis.__ANALYSIS_HOST__?.expandEldritchPatternsForMatching;
  if (typeof fn === 'function') return fn(target);
  return [...new Set([target.effectPattern, target.canonicalPattern].filter(Boolean))];
}
`

function createSandboxBridgePlugin() {
  const openccPath = path.resolve(repoRoot, 'electron', 'modules', 'localization', 'opencc.js').toLowerCase()
  const crossServerMapPath = path.resolve(repoRoot, 'electron', 'modules', 'crafting', 'crossServerMap.js').toLowerCase()
  return {
    name: 'analysis-rules-sandbox-bridge',
    setup(build) {
      build.onResolve({ filter: /^node:/ }, (args) => ({
        errors: [{ text: `禁止在纯分析引擎包中导入 Node 内置模块：${args.path}（来自 ${args.importer}）` }]
      }))
      build.onResolve({ filter: /^(?:fs|path|crypto|os|child_process|module|url|zlib|http|https|net|tls|electron)$/ }, (args) => ({
        errors: [{ text: `禁止在纯分析引擎包中导入宿主模块：${args.path}（来自 ${args.importer}）` }]
      }))
      build.onLoad({ filter: /opencc\.js$/ }, (args) => {
        if (path.resolve(args.path).toLowerCase() === openccPath) {
          return { contents: OPENCC_SHIM_SOURCE, loader: 'js' }
        }
        return null
      })
      build.onLoad({ filter: /crossServerMap\.js$/ }, (args) => {
        if (path.resolve(args.path).toLowerCase() === crossServerMapPath) {
          return { contents: CROSS_SERVER_MAP_SHIM_SOURCE, loader: 'js' }
        }
        return null
      })
    }
  }
}

export async function bundleAnalysisEngine({ entryPath = ENTRY_PATH } = {}) {
  const result = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: '__ANALYSIS_ENGINE__',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    target: ['es2022'],
    minifySyntax: true,
    minifyWhitespace: false,
    charset: 'utf8',
    plugins: [createSandboxBridgePlugin()]
  })

  if (!result.outputFiles?.length) {
    throw new Error('esbuild 未生成任何打包产物')
  }

  const code = result.outputFiles[0].text
  const forbiddenPatterns = [
    /\brequire\s*\(\s*['"](?:node:|fs|path|crypto|child_process|os|electron)['"]/i,
    /\bimport\s*\(\s*['"](?:node:|fs|path|crypto|child_process|os|electron)['"]/i,
    /\bfrom\s+['"]node:/i,
    /(?<![\w$])structuredClone\s*\(/
  ]
  for (const pattern of forbiddenPatterns) {
    if (pattern.test(code)) {
      throw new Error(`打包产物包含禁止的宿主模块或非沙箱全局 API：${pattern}`)
    }
  }

  return {
    code,
    bytes: Buffer.byteLength(code, 'utf8')
  }
}

function assertEqualJson(actual, expected, label) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) {
    throw new Error(`沙箱一致性自检失败 [${label}]：\n  sandbox=${a.slice(0, 300)}\n  builtin=${b.slice(0, 300)}`)
  }
}

export function verifySandboxedBundle({ code, catalogPatches }) {
  const sandboxed = loadSandboxedAnalysisEngine({ code, catalogPatches, timeoutMs: 1500 })
  const smoke = runEngineSmokeCheck(sandboxed)

  // 关键解析/匹配/查价/补丁/汉化一致性比对（沙箱 vs 内置）
  const sampleRare = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '魔灵 缠绕',
    '紫晶戒指',
    '--------',
    '需求:',
    '等级: 64',
    '--------',
    '物品等级: 84',
    '--------',
    '+23% 混沌抗性 (implicit)',
    '--------',
    '+78 最大生命',
    '+42% 火焰抗性'
  ].join('\n')

  const builtinParsed = builtinEngine.parseItemInfo(sampleRare)
  const sandboxParsed = sandboxed.parseItemInfo(sampleRare)
  assertEqualJson(sandboxParsed, builtinParsed, 'parseItemInfo')

  const affixRule = [{ id: 'verify-rare', requiredAffixes: [{ keyword: '最大生命' }, { keyword: '火焰抗性' }] }]
  assertEqualJson(
    sandboxed.matchAffixes(sandboxParsed, affixRule),
    builtinEngine.matchAffixes(builtinParsed, affixRule),
    'matchAffixes'
  )

  const miniCatalog = {
    schemaVersion: 5,
    game: 'poe1',
    locale: 'zh-CN',
    provider: 'poe-cn',
    gameVersion: '3.30.0',
    generatedAt: '2026-12-02T00:00:00.000Z',
    pseudoRuleVersion: 'verify',
    pseudoRuleSource: { commit: 'verify', file: 'verify' },
    sources: ['verify'],
    items: [{ key: 'ring-1', name: '紫晶戒指', baseType: '紫晶戒指', text: '紫晶戒指', discriminator: '', category: 'accessory', unique: false }],
    stats: [
      { key: 's-life', label: '+数值 最大生命', matchers: ['+# 最大生命'], ids: { explicit: 'explicit.stat_3299347043' }, refs: ['+# to maximum Life'] },
      { key: 's-fire', label: '+数值% 火焰抗性', matchers: ['+#% 火焰抗性'], ids: { explicit: 'explicit.stat_3372524247' }, refs: ['+#% to Fire Resistance'] },
      { key: 's-chaos', label: '+数值% 混沌抗性', matchers: ['+#% 混沌抗性'], ids: { implicit: 'implicit.stat_2923486259' }, refs: ['+#% to Chaos Resistance'] }
    ],
    pseudoRules: [],
    statEquivalenceGroups: [],
    unqueryableStats: [],
    currencyLabels: { chaos: '混沌石' }
  }

  const patchedCatalog = sandboxed.applyCatalogPatch(miniCatalog, {
    addItems: [{ type: '测试新底材', name: '', category: 'accessory', unique: false }],
    addStats: [{ matchers: ['测试新词缀 # 点'], ids: { explicit: ['explicit.stat_9999999999'] } }],
    patchStats: [{ id: 'explicit.stat_3299347043', appendMatchers: ['+# 生命上限别名'] }],
    addUnqueryableStats: [],
    addCurrencyLabels: { divine: '神圣石' },
    addChartRegions: {}
  })
  if (!patchedCatalog.items.some((i) => i.baseType === '测试新底材')) {
    throw new Error('沙箱 applyCatalogPatch 未生效（addItems）')
  }
  if (!sandboxed.resolveCatalogStat(patchedCatalog, '测试新词缀 12 点', 'explicit').match) {
    throw new Error('沙箱 applyCatalogPatch 未生效（addStats）')
  }
  if (!sandboxed.resolveCatalogStat(patchedCatalog, '+50 生命上限别名', 'explicit').match) {
    throw new Error('沙箱 applyCatalogPatch 未生效（patchStats）')
  }
  if (miniCatalog.items.length !== 1) {
    throw new Error('applyCatalogPatch 破坏了原始 baseCatalog')
  }

  const builtinModel = builtinEngine.createPriceCheckModel(builtinParsed, miniCatalog)
  const sandboxModel = sandboxed.createPriceCheckModel(sandboxParsed, miniCatalog)
  assertEqualJson(sandboxModel, builtinModel, 'createPriceCheckModel')

  const trustedModel = {
    ...builtinModel,
    stats: builtinModel.stats.map((stat, idx) => (idx === 0
      ? {
          ...stat,
          queryVariants: [
            { id: stat.id, type: stat.type },
            { id: 'implicit.stat_2923486259', type: 'implicit' }
          ]
        }
      : stat)),
    mercenarySkillGroups: [
      {
        key: 'verify-merc-group',
        enabled: true,
        skill: { key: 'verify-merc-skill', id: 'mercenary.skill_1', type: 'mercenary', text: '测试技能', name: '测试技能' },
        supports: [
          { key: 'verify-merc-support', id: 'mercenary.support_1', type: 'mercenary', text: '测试辅助', name: '测试辅助', tier: 1, enabled: true }
        ]
      }
    ]
  }
  assertEqualJson(
    sandboxed.sanitizePriceCheckModel(trustedModel, miniCatalog, trustedModel.facts, trustedModel.item?.category, trustedModel),
    builtinEngine.sanitizePriceCheckModel(trustedModel, miniCatalog, trustedModel.facts, trustedModel.item?.category, trustedModel),
    'sanitizePriceCheckModel'
  )
  assertEqualJson(
    sandboxed.sanitizePriceCheckOptions({ status: 'available', currency: 'divine', collapseListings: true }),
    builtinEngine.sanitizePriceCheckOptions({ status: 'available', currency: 'divine', collapseListings: true }),
    'sanitizePriceCheckOptions'
  )
  assertEqualJson(
    sandboxed.buildOfficialTradeQuery(sandboxModel),
    builtinEngine.buildOfficialTradeQuery(builtinModel),
    'buildOfficialTradeQuery'
  )

  const dict = sandboxed.createLocalizationDictionary([])
  if (typeof dict?.resolve !== 'function') {
    throw new Error('沙箱 createLocalizationDictionary 返回对象无效')
  }

  return { ok: true, smoke }
}

function generateDefaultReleaseMeta(builtinMeta) {
  const now = new Date()
  const pad = (n, len = 2) => String(n).padStart(len, '0')
  const ymd = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`
  const hm = `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`
  const candidateSeq = Number(`${ymd}${pad(now.getUTCHours())}`)
  const baseSeq = Number(builtinMeta?.ruleSeq) || 0
  const ruleSeq = candidateSeq > baseSeq ? candidateSeq : baseSeq + 1
  const releaseId = `${ymd}-${hm}`
  return { releaseId, ruleSeq }
}

function parseArgs(argv) {
  const pkg = JSON.parse(readFileSync(PACKAGE_JSON_PATH, 'utf8'))
  const builtinMeta = JSON.parse(readFileSync(BUILTIN_META_PATH, 'utf8'))
  const defaults = generateDefaultReleaseMeta(builtinMeta)
  const args = {
    releaseId: defaults.releaseId,
    ruleSeq: defaults.ruleSeq,
    minAppVersion: pkg.version || '2.2.0',
    gameVersion: builtinMeta.gameVersion || '3.30.0',
    notes: 'Analysis rules bundle',
    privateKeyPath: process.env.ANALYSIS_RULES_PRIVATE_KEY_FILE || DEFAULT_PRIVATE_KEY_PATH,
    dryRunKey: false,
    stampBuiltin: false,
    json: false,
    outPath: ''
  }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--dry-run-key') args.dryRunKey = true
    else if (token === '--stamp-builtin') args.stampBuiltin = true
    else if (token === '--json') args.json = true
    else if (token === '--release-id' && argv[i + 1]) args.releaseId = argv[++i]
    else if (token === '--rule-seq' && argv[i + 1]) args.ruleSeq = Number(argv[++i])
    else if (token === '--min-app-version' && argv[i + 1]) args.minAppVersion = argv[++i]
    else if (token === '--game-version' && argv[i + 1]) args.gameVersion = argv[++i]
    else if (token === '--notes' && argv[i + 1]) args.notes = argv[++i]
    else if (token === '--private-key' && argv[i + 1]) args.privateKeyPath = path.resolve(argv[++i])
    else if (token === '--out' && argv[i + 1]) args.outPath = path.resolve(argv[++i])
  }
  if (!args.outPath) {
    args.outPath = path.join(DIST_DIR, `analysis-rules-${args.releaseId}.json`)
  }
  return args
}

export function stampBuiltinMeta({ gameVersion } = {}) {
  const pkg = JSON.parse(readFileSync(PACKAGE_JSON_PATH, 'utf8'))
  const existing = JSON.parse(readFileSync(BUILTIN_META_PATH, 'utf8'))
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const ymd00 = Number(`${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}00`)
  const nextSeq = Math.max(ymd00, (Number(existing.ruleSeq) || 0) + 1)
  const nextMeta = {
    engineApiVersion: 1,
    releaseId: `builtin-${pkg.version || '2.2.0'}`,
    ruleSeq: nextSeq,
    gameVersion: gameVersion || existing.gameVersion || '3.30.0'
  }
  writeFileSync(BUILTIN_META_PATH, `${JSON.stringify(nextMeta, null, 2)}\n`, 'utf8')
  return nextMeta
}

export async function packAndSignRules(options = {}) {
  const catalogPatches = normalizeCatalogPatches(JSON.parse(readFileSync(PATCHES_PATH, 'utf8')))
  const { code, bytes: rawCodeBytes } = await bundleAnalysisEngine()
  verifySandboxedBundle({ code, catalogPatches })

  let privateKeyPem
  let usingEphemeralKey = false
  if (options.dryRunKey) {
    const pair = generateKeyPairSync('ed25519', {
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' }
    })
    privateKeyPem = pair.privateKey
    usingEphemeralKey = true
  } else {
    const keyPath = options.privateKeyPath || DEFAULT_PRIVATE_KEY_PATH
    if (!existsSync(keyPath)) {
      throw new Error(`未找到离线签名私钥：${keyPath}（请先运行 npm run rules:init-key 或传入 --dry-run-key）`)
    }
    privateKeyPem = readFileSync(keyPath, 'utf8')
  }

  const release = buildSignedRulesRelease(
    {
      code,
      catalogPatches,
      releaseId: options.releaseId,
      ruleSeq: options.ruleSeq,
      minAppVersion: options.minAppVersion,
      gameVersion: options.gameVersion,
      notes: options.notes
    },
    privateKeyPem
  )

  // 使用对应公钥双重回环验签与解包检查
  const publicKeyPem = createPublicKey(privateKeyPem).export({ type: 'spki', format: 'pem' }).toString()
  const verifiedManifest = verifyRulesEnvelope(release.envelope, publicKeyPem, { engineApiVersion: 1 })
  decodeRulesBundle(release.gzipBytes, verifiedManifest.bundle)

  const outPath = path.resolve(options.outPath)
  mkdirSync(path.dirname(outPath), { recursive: true })
  writeFileSync(outPath, `${JSON.stringify(release.uploadPackage, null, 2)}\n`, 'utf8')

  return {
    outPath,
    usingEphemeralKey,
    keyId: release.envelope.keyId,
    manifestHash: release.manifestHash,
    releaseId: verifiedManifest.releaseId,
    ruleSeq: verifiedManifest.ruleSeq,
    gameVersion: verifiedManifest.gameVersion,
    minAppVersion: verifiedManifest.minAppVersion,
    notes: verifiedManifest.notes,
    rawCodeBytes,
    gzipBytes: verifiedManifest.bundle.bytes,
    uncompressedBytes: verifiedManifest.bundle.uncompressedBytes,
    bundleSha256: verifiedManifest.bundle.sha256
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const args = parseArgs(process.argv.slice(2))
  if (args.stampBuiltin) {
    const meta = stampBuiltinMeta({ gameVersion: args.gameVersion })
    if (args.json) {
      console.log(JSON.stringify(meta, null, 2))
    } else {
      console.log('已更新内置规则元数据 electron/modules/analysisRules/builtinMeta.json：')
      console.log(JSON.stringify(meta, null, 2))
    }
    process.exit(0)
  }

  packAndSignRules(args)
    .then((summary) => {
      if (args.json) {
        console.log(JSON.stringify(summary, null, 2))
      } else {
        console.log('物品分析规则包打包、沙箱自检与离线签名全部通过！')
        if (summary.usingEphemeralKey) {
          console.log('[提示] 本次使用了 --dry-run-key 临时测试密钥，仅用于本地校验，不可用于线上发布。')
        }
        console.log(`  releaseId        : ${summary.releaseId}`)
        console.log(`  ruleSeq          : ${summary.ruleSeq}`)
        console.log(`  gameVersion      : ${summary.gameVersion}`)
        console.log(`  minAppVersion    : ${summary.minAppVersion}`)
        console.log(`  keyId            : ${summary.keyId}`)
        console.log(`  gzipBytes        : ${summary.gzipBytes} bytes`)
        console.log(`  uncompressedBytes: ${summary.uncompressedBytes} bytes`)
        console.log(`  bundle.sha256    : ${summary.bundleSha256}`)
        console.log(`  manifestHash     : ${summary.manifestHash}`)
        console.log(`  output           : ${summary.outPath}`)
      }
    })
    .catch((error) => {
      console.error('[rules:pack] 失败：', error?.message || error)
      process.exit(1)
    })
}
