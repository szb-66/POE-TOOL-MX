import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { LocalizationRuntime } from '../electron/modules/localization/runtime.js'
import { LocalizationService } from '../electron/modules/localization/service.js'
import { CLIENT_DICTIONARY_ALIGNER_VERSION } from '../electron/modules/localization/clientDictionaryAligner.js'
import { evaluateClipboardItem, isKeywordOnlyCraftingRules } from '../electron/modules/item/evaluateClipboardItem.js'
import { matchAffixes, matchEldritchImplicits } from '../electron/modules/item/matcher.js'
import { handlePipeParseRequest, PARSE_REQ_PREFIX, PARSE_RES_PREFIX } from '../electron/modules/python/parsePipe.js'
import { createStartupLogger } from '../electron/modules/system/startupLog.js'
import { collectSubsystemStatuses } from '../electron/modules/system/diagnosticCollectors.js'
import { createDiagnosticsSnapshot } from '../electron/modules/system/diagnostics.js'
import { bundleAnalysisEngine } from '../scripts/rules/packAndSign.js'
import { loadSandboxedAnalysisEngine } from '../electron/modules/analysisRules/sandbox.js'

const sha256 = (value) => createHash('sha256').update(value).digest('hex')

const FLASK_ENTRIES = JSON.parse(
  fs.readFileSync(new URL('./fixtures/price-check-flask-entries.json', import.meta.url), 'utf8')
)
const FLASK_SUGGEST_ENTRIES = JSON.parse(
  fs.readFileSync(new URL('./fixtures/flask-affix-suggestion-entries.json', import.meta.url), 'utf8')
)

const REAL_USER_FLASK_TEXT = [
  '物品类别: 魔力药剂',
  '稀 有 度: 魔法',
  '硝酸盐的 圣语魔力药剂[八级]',
  '--------',
  '5.50 秒内回复 605 (augmented) 魔力',
  '每次使用会从 35 充能次数中消耗 8 (augmented) 次',
  '目前有 0 充能次数',
  '--------',
  '需求:',
  '等级: 36 (unmet)',
  '--------',
  '物品等级: 38',
  '--------',
  '{ ▲ 前缀词缀 "硝酸盐的" (等阶：5) }',
  '充能次数按照每次使用提高 22(20-25)%',
  '回复量提高 26(21-26)%',
  '--------',
  '点击右键以喝下药剂。只有装备于腰带上时才会充能。击败怪物时会回复充能次数。'
].join('\n')

const ENDURING_FLASK_WITH_UNRESOLVED_SUFFIX = [
  '物品类别: 魔力药剂',
  '稀 有 度: 魔法',
  '持久的 圣语魔力药剂[八级]',
  '--------',
  '5.50 秒内回复 205 (augmented) 魔力',
  '每次使用会从 35 充能次数中消耗 8 次',
  '目前有 0 充能次数',
  '--------',
  '需求:',
  '等级: 36 (unmet)',
  '--------',
  '物品等级: 38',
  '--------',
  '{ ▲ 前缀词缀 "持久的" (等阶：1) }',
  '回复量降低 66%',
  '未保留的魔力充满时，效果不会消失',
  '效果不会堆叠',
  '{ ▲ 后缀词缀 "古老第三方之" (等阶：3) }',
  '第三方旧译文药剂充能额外附加 14(12-16)%',
  '--------',
  '点击右键以喝下药剂。只有装备于腰带上时才会充能。击败怪物时会回复充能次数。'
].join('\n')

function createRealFlaskRuntime() {
  const extraEntries = [
    {
      kind: 'dat',
      table: 'baseitemtypes',
      id: 'FlaskMana12',
      field: 'Name',
      en: 'Eternal Mana Flask',
      cn: '圣语魔力药剂',
      tw: '永恆魔力藥劑',
      sourceHash: sha256('Eternal Mana Flask')
    },
    {
      kind: 'dat',
      table: 'mods',
      id: 'FlaskIncreasedRecoveryAmountIncreasedChargesUsed5',
      field: 'Name',
      en: 'Concentrated',
      cn: '硝酸盐的',
      tw: '濃縮的',
      sourceHash: sha256('Concentrated')
    },
    {
      kind: 'dat',
      table: 'mods',
      id: 'FlaskEffectNotRemovedOnFullMana1',
      field: 'Name',
      en: 'Enduring',
      cn: '持久的',
      tw: '持久的',
      sourceHash: sha256('Enduring')
    },
    {
      kind: 'stat',
      table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'local_flask_amount_to_recover_+%',
      field: 'variant:0',
      en: '{0}% increased Amount Recovered',
      cn: '回复量提高 {0}%',
      tw: '增加 {0}% 回復量',
      sourceHash: sha256('{0}% increased Amount Recovered'),
      stats: {
        ids: ['local_flask_amount_to_recover_+%'],
        variants: [
          { condition: '1|#', handlers: '', placeholders: ['%', '{0}'] },
          { condition: '#|-1', handlers: 'negate 1', placeholders: ['%', '{0}'] }
        ]
      }
    },
    {
      kind: 'stat',
      table: 'metadata/statdescriptions/stat_descriptions.csd',
      id: 'local_flask_amount_to_recover_+%',
      field: 'variant:1',
      en: '{0}% reduced Amount Recovered',
      cn: '回复量降低 {0}%',
      tw: '減少 {0}% 回復量',
      sourceHash: sha256('{0}% reduced Amount Recovered'),
      stats: {
        ids: ['local_flask_amount_to_recover_+%'],
        variants: [
          { condition: '1|#', handlers: '', placeholders: ['%', '{0}'] },
          { condition: '#|-1', handlers: 'negate 1', placeholders: ['%', '{0}'] }
        ]
      }
    }
  ]
  const entries = [...FLASK_ENTRIES, ...FLASK_SUGGEST_ENTRIES, ...extraEntries]
  return new LocalizationRuntime({
    serverId: 'international',
    entries: () => entries,
    revision: () => 'rev-real-flask'
  })
}

test('isKeywordOnlyCraftingRules 准确区分纯关键词模式与严格保护边界', () => {
  assert.equal(isKeywordOnlyCraftingRules(null), false)
  assert.equal(isKeywordOnlyCraftingRules({}), false)
  assert.equal(isKeywordOnlyCraftingRules({ map: { targetKind: 'atlas' } }), false)
  assert.equal(isKeywordOnlyCraftingRules({ moduleThree: { enabled: true, socket: { enabled: true, count: 6 } } }), false)

  // 纯关键词配置（对象/字符串/多组含禁用目录组）
  assert.equal(isKeywordOnlyCraftingRules({
    moduleTwo: {
      enabled: true,
      mode: 'alteration',
      affixGroups: [{
        enabled: true,
        requiredAffixes: [{ kind: 'keyword', keyword: '效果不会消失', minTier: null }],
        selectedAffixes: []
      }]
    }
  }), true)

  assert.equal(isKeywordOnlyCraftingRules({
    moduleTwo: {
      enabled: true,
      requiredAffixes: ['效果不会消失'],
      selectedAffixes: []
    }
  }), true)

  assert.equal(isKeywordOnlyCraftingRules({
    moduleTwo: {
      enabled: true,
      affixGroups: [
        { enabled: false, requiredAffixes: [{ kind: 'catalog', effectPattern: '+# 最大生命', minTier: 1 }], selectedAffixes: [] },
        { enabled: true, requiredAffixes: [{ kind: 'keyword', keyword: '效果不会消失' }], selectedAffixes: [] }
      ]
    }
  }), true)

  // 带 minTier / catalog / modId / 智能崇高 / 空条件 / 古灵目录条件均严格保护
  assert.equal(isKeywordOnlyCraftingRules({
    moduleTwo: {
      enabled: true,
      affixGroups: [{
        requiredAffixes: [{ kind: 'keyword', keyword: '效果不会消失', minTier: 1 }],
        selectedAffixes: []
      }]
    }
  }), false)

  assert.equal(isKeywordOnlyCraftingRules({
    moduleTwo: {
      enabled: true,
      affixGroups: [{
        requiredAffixes: [{ kind: 'catalog', effectPattern: '+# 最大生命', minTier: null }],
        selectedAffixes: []
      }]
    }
  }), false)

  assert.equal(isKeywordOnlyCraftingRules({
    moduleTwo: {
      enabled: true,
      affixGroups: [{
        requiredAffixes: [{ keyword: '效果不会消失', modId: 'FlaskEffectNotRemovedOnFullMana1' }],
        selectedAffixes: []
      }]
    }
  }), false)

  assert.equal(isKeywordOnlyCraftingRules({
    moduleTwo: {
      enabled: true,
      mode: 'alteration',
      enableAlterationExalted: true,
      affixGroups: [{ requiredAffixes: ['效果不会消失'], selectedAffixes: [] }]
    }
  }), false)

  assert.equal(isKeywordOnlyCraftingRules({
    moduleTwo: {
      enabled: true,
      affixGroups: [{ requiredAffixes: [], selectedAffixes: [] }]
    }
  }), false)

  assert.equal(isKeywordOnlyCraftingRules({
    moduleEldritch: {
      enabled: true,
      targets: [{ kind: 'catalog', effectPattern: '+#% 火焰抗性', canonicalKey: 'fire_res' }]
    }
  }), false)

  assert.equal(isKeywordOnlyCraftingRules({
    moduleEldritch: {
      enabled: true,
      targets: ['火焰抗性']
    }
  }), true)
})

test('真实国际服第三方汉化魔力药剂原文（含 [八级] 与 ▲）：纯关键词温和放行、命中停手、直接匹配原文与严格保护端到端验证', () => {
  const runtime = createRealFlaskRuntime()
  const keywordOnlyConfig = {
    localizationRevision: 'rev-real-flask',
    moduleTwo: {
      enabled: true,
      mode: 'alteration',
      affixGroups: [{
        id: 'g1',
        name: '组合 1',
        enabled: true,
        requiredAffixes: [{ kind: 'keyword', keyword: '效果不会消失', minTier: null }],
        selectedAffixes: []
      }]
    }
  }

  // 1. 真实原文 + 纯关键词（必选「效果不会消失」，无 T 级）：不抛 LOCALIZATION_UNRESOLVED，返回 affixMatch: false 可继续洗
  const missEval = evaluateClipboardItem({
    clipboardText: REAL_USER_FLASK_TEXT,
    config: keywordOnlyConfig,
    requestId: 101,
    localizationRuntime: runtime
  })
  assert.equal(missEval.result.error, undefined)
  assert.equal(missEval.result.errorCode, undefined)
  assert.equal(missEval.notifyOverlay, true)
  assert.equal(missEval.result.category, '魔力药剂')
  assert.equal(missEval.result.rarity, '魔法')
  assert.equal(missEval.result.baseName, 'Eternal Mana Flask', '[八级] 应被通用清理且不影响底材识别')
  assert.equal(missEval.result.displayName, '硝酸盐的 圣语魔力药剂')
  assert.equal(missEval.result.affixMatch, false)
  assert.equal(missEval.result.modifiers.length, 1)
  assert.equal(missEval.result.modifiers[0].type, 'prefix', '▲ 符号不得影响前缀识别')
  assert.equal(missEval.result.modifiers[0].tier, 5, '▲ 符号不得影响等阶识别')
  assert.ok(
    missEval.result.displayExplicitMods.includes('充能次数按照每次使用提高 22(20-25)%'),
    '未识别词缀原文应保留在 displayExplicitMods'
  )
  assert.ok(
    missEval.result.displayExplicitMods.includes('回复量提高 26(21-26)%'),
    '同组已识别词缀原文应完整保留'
  )
  assert.deepEqual(missEval.result.unresolvedModifierLines, ['充能次数按照每次使用提高 22(20-25)%'])
  assert.deepEqual(missEval.unresolvedLines, ['充能次数按照每次使用提高 22(20-25)%'])

  // 1b. 通过 parsePipe 路由时：不触发错误遥测、不阻断制作，且后台静默上报未匹配中文行（LOCALIZATION_STATS_PARTIAL）
  const pipeResponses = []
  const telemetryErrors = []
  const unmatchedReports = []
  const handled = handlePipeParseRequest({
    line: `${PARSE_REQ_PREFIX}${JSON.stringify({ clipboard: REAL_USER_FLASK_TEXT, requestId: 102 })}`,
    config: keywordOnlyConfig,
    mode: 'items',
    localizationRuntime: runtime,
    onboardingTelemetry: { recordError: (code) => telemetryErrors.push(code) },
    errorDiagnostics: { recordUnmatchedCnLines: (payload) => unmatchedReports.push(payload) },
    writeResponse: (payload) => pipeResponses.push(payload)
  })
  assert.equal(handled, true)
  assert.equal(pipeResponses.length, 1)
  assert.ok(pipeResponses[0].startsWith(PARSE_RES_PREFIX))
  const pipeResult = JSON.parse(pipeResponses[0].slice(PARSE_RES_PREFIX.length))
  assert.equal(pipeResult.error, undefined)
  assert.equal(pipeResult.affixMatch, false)
  assert.deepEqual(telemetryErrors, [], '温和放行不得记录 LOCALIZATION_UNRESOLVED 阻塞报错')
  assert.equal(unmatchedReports.length, 1, '温和放行仍应静默采集未匹配中文行')
  assert.deepEqual(unmatchedReports[0].lines, ['充能次数按照每次使用提高 22(20-25)%'])
  assert.equal(unmatchedReports[0].featureKey, 'item_craft')
  assert.equal(unmatchedReports[0].errorCode, 'LOCALIZATION_STATS_PARTIAL')

  // 2. 洗出「持久的 圣语魔力药剂[八级]」+ 一条未识别第三方后缀：不抛异常，精准命中 affixMatch: true 停手
  const hitEval = evaluateClipboardItem({
    clipboardText: ENDURING_FLASK_WITH_UNRESOLVED_SUFFIX,
    config: keywordOnlyConfig,
    requestId: 103,
    localizationRuntime: runtime
  })
  assert.equal(hitEval.result.error, undefined)
  assert.equal(hitEval.result.baseName, 'Eternal Mana Flask')
  assert.equal(hitEval.result.affixMatch, true)
  assert.deepEqual(hitEval.result.unresolvedModifierLines, ['第三方旧译文药剂充能额外附加 14(12-16)%'])

  // 2b. 英文大小写无关与繁体关键词同样命中
  for (const kw of ['effect is not removed', 'EFFECT IS NOT REMOVED', '效果不會消失', '效果不會堆疊']) {
    const res = evaluateClipboardItem({
      clipboardText: ENDURING_FLASK_WITH_UNRESOLVED_SUFFIX,
      config: {
        localizationRevision: 'rev-real-flask',
        moduleTwo: {
          enabled: true,
          affixGroups: [{ requiredAffixes: [{ kind: 'keyword', keyword: kw }], selectedAffixes: [] }]
        }
      },
      localizationRuntime: runtime
    })
    assert.equal(res.result.error, undefined, kw)
    assert.equal(res.result.affixMatch, true, `关键词 ${kw} 应命中`)
  }

  // 3. 直接匹配未识别行本身中文关键词（如「充能次数按照每次使用」）：因保留原文，直接命中 affixMatch: true
  const unresolvedDirectHit = evaluateClipboardItem({
    clipboardText: REAL_USER_FLASK_TEXT,
    config: {
      localizationRevision: 'rev-real-flask',
      moduleTwo: {
        enabled: true,
        affixGroups: [{ requiredAffixes: [{ kind: 'keyword', keyword: '充能次数按照每次使用' }], selectedAffixes: [] }]
      }
    },
    localizationRuntime: runtime
  })
  assert.equal(unresolvedDirectHit.result.error, undefined)
  assert.equal(unresolvedDirectHit.result.affixMatch, true)

  // 4. 带 minTier 的关键词配置：遇到未识别词缀行仍严格报 LOCALIZATION_UNRESOLVED 停机保护
  const minTierEval = evaluateClipboardItem({
    clipboardText: REAL_USER_FLASK_TEXT,
    config: {
      localizationRevision: 'rev-real-flask',
      moduleTwo: {
        enabled: true,
        affixGroups: [{ requiredAffixes: [{ kind: 'keyword', keyword: '效果不会消失', minTier: 1 }], selectedAffixes: [] }]
      }
    },
    localizationRuntime: runtime
  })
  assert.equal(minTierEval.result.errorCode, 'LOCALIZATION_UNRESOLVED')
  assert.equal(minTierEval.notifyOverlay, false)

  // 5. 结构化目录词缀配置：遇到未识别词缀行仍严格报 LOCALIZATION_UNRESOLVED 停机保护
  const catalogEval = evaluateClipboardItem({
    clipboardText: REAL_USER_FLASK_TEXT,
    config: {
      localizationRevision: 'rev-real-flask',
      moduleTwo: {
        enabled: true,
        affixGroups: [{
          requiredAffixes: [{
            kind: 'catalog',
            effectPattern: '回复量降低 #%\n未保留的魔力充满时，效果不会消失\n效果不会堆叠',
            minTier: null
          }],
          selectedAffixes: []
        }]
      }
    },
    localizationRuntime: runtime
  })
  assert.equal(catalogEval.result.errorCode, 'LOCALIZATION_UNRESOLVED')
  assert.equal(catalogEval.notifyOverlay, false)

  // 6. 物品核心身份区（底材名）本身未识别时，即使纯关键词配置也必须严格报 LOCALIZATION_UNRESOLVED
  const unknownBaseText = REAL_USER_FLASK_TEXT.replace('圣语魔力药剂[八级]', '完全未知第三方魔力瓶[八级]')
  const unknownBaseEval = evaluateClipboardItem({
    clipboardText: unknownBaseText,
    config: keywordOnlyConfig,
    localizationRuntime: runtime
  })
  assert.equal(unknownBaseEval.result.errorCode, 'LOCALIZATION_UNRESOLVED')
})

test('matcher.js 沙箱兼容：打包后在 analysisRules 沙箱中正常运行大小写无关与繁简关键词匹配（含 crafted/implicit displayText）', async () => {
  const { code } = await bundleAnalysisEngine()
  const engine = loadSandboxedAnalysisEngine({ code })
  const item = {
    explicitMods: ['+80 to maximum Life'],
    displayExplicitMods: ['+80 最大生命'],
    craftedMods: ['第三方工艺未识别词缀 12%'],
    displayCraftedMods: ['第三方工藝未識別詞綴 12%'],
    implicitMods: ['Fire Resistance'],
    displayImplicitMods: ['火焰抗性'],
    modifiers: []
  }

  assert.equal(engine.matchAffixes(item, [{ requiredAffixes: ['MAXIMUM LIFE'] }]).isMatch, true)
  assert.equal(engine.matchAffixes(item, [{ requiredAffixes: ['第三方工艺未识别'] }]).isMatch, true)
  assert.equal(matchAffixes(item, [{ requiredAffixes: ['第三方工藝未識別'] }]).isMatch, true)
  assert.equal(matchEldritchImplicits(item, ['fire resistance']).isMatch, true)
  assert.equal(matchEldritchImplicits(item, ['火焰抗性']).isMatch, true)
})

test('startupLog.js 传入普通对象错误载荷时安全序列化，不再打印 [object Object] 且防循环引用/敏感路径泄露', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-startup-log-obj-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const logger = createStartupLogger({
    userDataPath: dir,
    homeDirectory: 'C:\\Users\\AliceTester',
    now: () => new Date('2026-12-30T10:00:00.000Z')
  })

  logger.warn('affix-patch', '静默跳过包体补丁检测', {
    code: 'HELPER_TIMEOUT',
    reasonCode: 'file_locked'
  })

  const circular = { code: 'ERR_LOOP', path: 'C:\\Users\\AliceTester\\secret.ggpk', token: 'topsecret123' }
  circular.self = circular
  logger.warn('affix-patch', '循环引用兜底', circular)

  const lines = fs.readFileSync(logger.filePath, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line))
  assert.equal(lines.length, 2)

  assert.equal(lines[0].phase, 'affix-patch')
  assert.equal(lines[0].reasonCode, 'file_locked')
  assert.doesNotMatch(lines[0].message, /\[object Object\]/)
  assert.match(lines[0].message, /HELPER_TIMEOUT/)
  assert.match(lines[0].message, /file_locked/)

  assert.doesNotMatch(lines[1].message, /\[object Object\]/)
  assert.match(lines[1].message, /\[Circular\]/)
  assert.doesNotMatch(lines[1].message, /AliceTester|topsecret123/)
})

test('diagnosticCollectors.js 与 createDiagnosticsSnapshot 补采 subsystems.localization 动态词典（Layer B）脱敏字段且无本地绝对路径泄露', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-diag-loc-layerb-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const gameDir = path.join(root, 'Users', 'PrivateUser', 'Games', 'PathOfExile')
  fs.mkdirSync(path.join(gameDir, 'Bundles2'), { recursive: true })
  fs.writeFileSync(path.join(gameDir, 'Bundles2', '_.index.bin'), Buffer.from('diag-index-v1'))
  const configPath = path.join(root, 'production_Config.ini')
  fs.writeFileSync(configPath, '[LANGUAGE]\r\nlanguage=en\r\n')

  const readyEntries = [{
    kind: 'dat',
    table: 'baseitemtypes',
    id: 'Metadata/Items/Belts/Belt3',
    field: 'Name',
    en: 'Heavy Belt',
    cn: '重革腰带',
    tw: '重革腰帶',
    sourceHash: sha256('Heavy Belt')
  }]
  const readyBundle = { manifest: { releaseId: 'rel-diag-1', gameVersion: '3.30.0' }, entries: readyEntries }
  const service = new LocalizationService({
    serverId: 'international',
    storageRoot: path.join(root, 'storage'),
    configPath,
    downloader: {
      load(filename) { return filename === 'ready.json' ? readyBundle : null },
      async loadAsync(filename) { return filename === 'ready.json' ? readyBundle : null },
      async check() { return { releaseId: 'rel-diag-1' } },
      async download() {},
      loadCachedHistory() { return null }
    },
    helper: {
      available: () => true,
      async run(op, input) {
        assert.equal(op, 'extract-client-dictionary')
        const payload = {
          protocolVersion: 1,
          extractorVersion: 1,
          clientType: 'steam',
          indexHash: sha256('diag-index-v1'),
          configLanguage: 'en',
          languagesDatSlot: 'English',
          englishSlotHasCjk: true,
          detectedSlot: 'English',
          isEnglishOriginal: false,
          skippedTables: [{ table: 'mods', reason: 'schema drift' }],
          datEntries: [
            { table: 'baseitemtypes', id: 'Metadata/Items/Belts/Belt3', field: 'Name', text: '重革巨带' }
          ],
          csdEntries: []
        }
        fs.writeFileSync(input.outputPath, JSON.stringify(payload), 'utf8')
        return { isEnglishOriginal: false, indexHash: payload.indexHash, outputPath: input.outputPath }
      }
    }
  })
  service.state.gameDirectory = gameDir
  service.state.scan = {
    configLanguage: 'en',
    thirdPartyPatchSignals: ['libggpk3_reference', 'C:\\Users\\PrivateUser\\leak.ggpk']
  }
  await service.refreshClientDictionaryOverlay()

  const collected = await collectSubsystemStatuses({ localization: service })
  assert.equal(collected.localization.configLanguage, 'en')
  assert.match(collected.localization.readOnlyRevision, /^rel-diag-1\+client:[a-f0-9]{12}$/)
  assert.deepEqual(collected.localization.thirdPartyPatchSignals, ['libggpk3_reference'])
  assert.equal(collected.localization.clientDictionary.status, 'ready')
  assert.equal(collected.localization.clientDictionary.detectedSlot, 'English')
  assert.equal(collected.localization.clientDictionary.detectedLanguage, 'zh-CN')
  assert.equal(collected.localization.clientDictionary.entryCount, 1)
  assert.equal(collected.localization.clientDictionary.alignerVersion, CLIENT_DICTIONARY_ALIGNER_VERSION)
  assert.equal(collected.localization.clientDictionary.skippedTableCount, 1)

  const snapshot = createDiagnosticsSnapshot({
    tier: 'detailed',
    subsystems: collected
  })
  assert.equal(snapshot.subsystems.localization.configLanguage, 'en')
  assert.equal(snapshot.subsystems.localization.readOnlyRevision, collected.localization.readOnlyRevision)
  assert.deepEqual(snapshot.subsystems.localization.thirdPartyPatchSignals, ['libggpk3_reference'])
  assert.equal(snapshot.subsystems.localization.clientDictionary.alignerVersion, CLIENT_DICTIONARY_ALIGNER_VERSION)
  assert.equal(snapshot.subsystems.localization.clientDictionary.status, 'ready')

  const serialized = JSON.stringify(snapshot)
  assert.doesNotMatch(serialized, /PrivateUser|PathOfExile|leak\.ggpk/i, '诊断包不得泄露任何本地绝对路径或用户名')
})
