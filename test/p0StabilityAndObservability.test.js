import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'

import { toElectronAccelerator } from '../shared/electronAccelerator.js'
import { ServerModeController } from '../electron/modules/app/serverMode.js'
import { DailyUsageDateStore, DailyUsageService } from '../electron/modules/dailyUsage/service.js'
import { PriceCheckService } from '../electron/modules/priceCheck/service.js'
import { CHAOS_ERROR_CODES, ChaosRecipeError } from '../electron/modules/chaosRecipe/errors.js'
import { MarketLocalizationService } from '../electron/modules/marketLocalization/service.js'
import {
  ALLOWED_PRICE_CHECK_FAILURE_REASONS,
  PRICE_CHECK_FAILURE_REASONS,
  classifyPriceCheckFailure,
  hasSuspectedAffixPatchText
} from '../shared/priceCheckFailure.js'
import { buildPriceCheckErrorGuide } from '../src/domains/priceCheck/priceCheckErrorGuide.js'
import {
  OnboardingTelemetryService,
  OnboardingTelemetryStateStore
} from '../electron/modules/onboardingTelemetry/service.js'
import { sanitizePriceCheckFailureEvent } from '../electron/modules/onboardingTelemetry/priceCheckFailure.js'
import {
  isDefaultShortcutAccelerator,
  sanitizeShortcutRegistrationEvent
} from '../electron/modules/onboardingTelemetry/shortcutRegistration.js'
import { createShortcutFailureTracker } from '../electron/modules/shortcuts/recoveryCoordinator.js'
import {
  getSafeAlternativeShortcuts,
  pickSafeAlternativeShortcut,
  replaceShortcutWithSafeAlternative
} from '../src/utils/shortcutConfig.js'
import { shouldRecordMechanicOcrFailure } from '../electron/modules/onboardingTelemetry/ocrFailure.js'
import { createElevatedHotkeyEnsurer } from '../electron/modules/shortcuts/elevatedHotkeyEnsurer.js'
import { detectGameClientKind } from '../electron/modules/localization/clientInstallation.js'
import {
  ALLOWED_FEATURE_IDS,
  FEATURE_USAGE_BY_ID,
  FEATURE_USAGE_CATALOG
} from '../shared/featureUsageCatalog.js'
import {
  ALLOWED_ONBOARDING_CLIENT_KINDS,
  normalizeOnboardingClientKind
} from '../shared/onboardingTelemetryCatalog.js'

async function makeTempDir(t, prefix) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  return dir
}

// =====================================================================
// 模块 A：P0-2 首启区服确认防污染与补报
// =====================================================================

test('ServerModeController.isServerConfirmed 准确区分纯新装、老用户升级与已确认区服', async (t) => {
  const freshDir = await makeTempDir(t, 'poe-sm-fresh-')
  const freshCtrl = new ServerModeController({
    userDataPath: freshDir,
    cleanup: async () => {},
    restart: () => {}
  })
  assert.equal(freshCtrl.mode, 'cn')
  assert.equal(freshCtrl.isServerConfirmed(), false)

  const confirmed = freshCtrl.confirmCurrent()
  assert.equal(confirmed.success, true)
  assert.equal(freshCtrl.isServerConfirmed(), true)
  assert.equal(JSON.parse(fs.readFileSync(path.join(freshDir, 'server-mode.json'), 'utf8')).server, 'cn')

  // 已有 server-mode.json 的安装默认已确认
  const reloadedCtrl = new ServerModeController({
    userDataPath: freshDir,
    cleanup: async () => {},
    restart: () => {}
  })
  assert.equal(reloadedCtrl.isServerConfirmed(), true)

  // 首启即自动生成的文件（window-state / game-window-titles / daily-usage-date / onboarding-telemetry-state）绝不误判为老用户
  const freshWithStartupFiles = await makeTempDir(t, 'poe-sm-fresh-startup-')
  fs.writeFileSync(path.join(freshWithStartupFiles, 'window-state.json'), '{}')
  fs.writeFileSync(path.join(freshWithStartupFiles, 'game-window-titles.json'), '{}')
  fs.mkdirSync(path.join(freshWithStartupFiles, 'feedback'), { recursive: true })
  fs.writeFileSync(path.join(freshWithStartupFiles, 'feedback', 'daily-usage-date-abc'), '2026-12-24')
  fs.writeFileSync(path.join(freshWithStartupFiles, 'feedback', 'onboarding-telemetry-state-abc.json'), '{}')
  const stillFreshCtrl = new ServerModeController({
    userDataPath: freshWithStartupFiles,
    cleanup: async () => {},
    restart: () => {}
  })
  assert.equal(stillFreshCtrl.isServerConfirmed(), false)

  // persistUnconfirmedState 显式落盘 { server: 'cn', confirmed: false }，重启后依然未确认
  assert.equal(stillFreshCtrl.persistUnconfirmedState(), true)
  const reloadedUnconfirmed = new ServerModeController({
    userDataPath: freshWithStartupFiles,
    cleanup: async () => {},
    restart: () => {}
  })
  assert.equal(reloadedUnconfirmed.isServerConfirmed(), false)

  // switchTo 重启失败回滚时恢复内存与磁盘上的 confirmed=false
  const rollbackCtrl = new ServerModeController({
    userDataPath: freshWithStartupFiles,
    cleanup: async () => {},
    restart: () => { throw new Error('restart failed') }
  })
  const switchRes = await rollbackCtrl.switchTo('international')
  assert.equal(switchRes.success, false)
  assert.equal(rollbackCtrl.isServerConfirmed(), false)
  const rolledDisk = JSON.parse(fs.readFileSync(path.join(freshWithStartupFiles, 'server-mode.json'), 'utf8'))
  assert.equal(rolledDisk.server, 'cn')
  assert.equal(rolledDisk.confirmed, false)

  // 老用户升级（无 server-mode.json 但存在真实历史业务文件或分服统计标记）视为已确认，不打扰老用户
  const legacyDir = await makeTempDir(t, 'poe-sm-legacy-')
  fs.writeFileSync(path.join(legacyDir, 'installed-update.json'), '{}')
  const legacyCtrl = new ServerModeController({
    userDataPath: legacyDir,
    cleanup: async () => {},
    restart: () => {}
  })
  assert.equal(legacyCtrl.isServerConfirmed(), true)

  const legacyUsageDir = await makeTempDir(t, 'poe-sm-legacy-usage-')
  fs.mkdirSync(path.join(legacyUsageDir, 'feedback'), { recursive: true })
  fs.writeFileSync(path.join(legacyUsageDir, 'feedback', 'daily-usage-server-date-abc'), '{}')
  const legacyUsageCtrl = new ServerModeController({
    userDataPath: legacyUsageDir,
    cleanup: async () => {},
    restart: () => {}
  })
  assert.equal(legacyUsageCtrl.isServerConfirmed(), true)
})

test('DailyUsageService 首启未确认区服时省略 server_mode，确认或切服重启后立即补报带 server_mode', async (t) => {
  const dir = await makeTempDir(t, 'poe-du-confirm-')
  const sentPayloads = []
  let confirmed = false
  let currentMode = 'cn'
  const fixedNow = Date.parse('2026-12-24T04:00:00.000Z')
  const fakeAuth = {
    getSession: async () => ({ accessToken: 'tok' }),
    invalidate() {}
  }
  const fakeFetch = async (_url, options) => {
    sentPayloads.push(JSON.parse(options.body))
    return {
      ok: true,
      status: 200,
      json: async () => ({ serverDate: '2026-12-24' })
    }
  }
  const config = { baseUrl: 'https://api.example.com' }

  const service = new DailyUsageService({
    config,
    auth: fakeAuth,
    appVersion: '2.7.0',
    runtimeMode: 'packaged',
    userDataPath: dir,
    getServerMode: () => currentMode,
    isServerConfirmed: () => confirmed,
    fetchImpl: fakeFetch,
    now: () => fixedNow
  })

  // 1) 首启未确认：发送无 server_mode 的 /usage（保留全服新增与秒退分母，绝不污染 cn 分服表）
  assert.equal(await service.report(), true)
  assert.equal(sentPayloads.length, 1)
  assert.equal(Object.hasOwn(sentPayloads[0], 'server_mode'), false)
  assert.equal(sentPayloads[0].app_version, '2.7.0')

  // 2) 当日再次调用普通 report() 且仍未确认：去重跳过
  assert.equal(await service.report(), false)
  assert.equal(sentPayloads.length, 1)

  // 3) 用户确认当前国服 -> reportServerConfirmed('cn') 不受当日无区服上报阻塞，立即补报
  confirmed = true
  assert.equal(await service.reportServerConfirmed('cn'), true)
  assert.equal(sentPayloads.length, 2)
  assert.equal(sentPayloads[1].server_mode, 'cn')

  // 4) 同日同服再次调用 reportServerConfirmed('cn') -> 幂等跳过
  assert.equal(await service.reportServerConfirmed('cn'), false)
  assert.equal(sentPayloads.length, 2)

  // 5) 场景 B：纯新装未确认报过无区服 /usage，随后切换国际服重启 -> 新进程 initialize() 立即补报 international
  const intlDir = await makeTempDir(t, 'poe-du-intl-')
  const intlPayloads = []
  const intlFetch = async (_url, options) => {
    intlPayloads.push(JSON.parse(options.body))
    return { ok: true, status: 200, json: async () => ({ serverDate: '2026-12-24' }) }
  }
  const firstRun = new DailyUsageService({
    config,
    auth: fakeAuth,
    appVersion: '2.7.0',
    runtimeMode: 'packaged',
    userDataPath: intlDir,
    getServerMode: () => 'cn',
    isServerConfirmed: () => false,
    fetchImpl: intlFetch,
    now: () => fixedNow
  })
  await firstRun.report()
  assert.equal(intlPayloads.length, 1)
  assert.equal(Object.hasOwn(intlPayloads[0], 'server_mode'), false)

  // 模拟重启进入国际服（isServerConfirmed=true, serverMode='international'）
  const dateStore = new DailyUsageDateStore({ userDataPath: intlDir, config })
  assert.equal(await dateStore.read(), '2026-12-24')
  assert.equal(await dateStore.readServerReport(), null)
  const secondRun = new DailyUsageService({
    config,
    auth: fakeAuth,
    appVersion: '2.7.0',
    runtimeMode: 'packaged',
    userDataPath: intlDir,
    dateStore,
    getServerMode: () => 'international',
    isServerConfirmed: () => true,
    fetchImpl: intlFetch,
    now: () => fixedNow
  })
  secondRun.started = true
  await secondRun.initialize()
  if (secondRun.inFlight) await secondRun.inFlight
  assert.equal(intlPayloads.length, 2)
  assert.equal(intlPayloads[1].server_mode, 'international')
  assert.deepEqual(await dateStore.readServerReport(), { date: '2026-12-24', serverMode: 'international' })
})

// =====================================================================
// 模块 B：P0-1 查价失败 14 项细分子码与精准浮窗引导
// =====================================================================

test('classifyPriceCheckFailure 精准覆盖全部 14 项低基数互斥子码', () => {
  assert.equal(PRICE_CHECK_FAILURE_REASONS.length, 14)

  const cases = [
    [{ code: 'CLIPBOARD_CAPTURE_EMPTY', message: '没有从游戏捕获到物品' }, { stage: 'capture' }, 'capture', 'clipboard_empty'],
    [{ code: 'GAME_NOT_FOREGROUND', details: { exitCode: 23 } }, { stage: 'capture' }, 'capture', 'game_not_foreground'],
    [{ code: 'server-mismatch', details: { detectedServerId: 'international' } }, { stage: 'precondition' }, 'precondition', 'server_mismatch'],
    [{ code: 'UNAUTHENTICATED', message: '请先登录国服账号' }, { stage: 'precondition' }, 'precondition', 'unauthenticated'],
    [{ code: 'SESSION_EXPIRED', message: '国服登录会话已失效' }, { stage: 'query' }, 'query', 'session_expired'],
    [{ code: 'INVALID_REQUEST', message: '请选择国服赛季' }, { stage: 'precondition' }, 'precondition', 'league_missing'],
    [{ code: 'UNSUPPORTED_POE2_ITEM', message: '暂不支持流放之路 2 物品' }, { stage: 'parse' }, 'parse', 'unsupported_item'],
    [{ code: 'ITEM_PARSE_FAILED', message: '解析失败' }, { stage: 'parse', itemText: '稀有度: 稀有\n<color=#ff0>【T1】+80 最大生命</color>' }, 'parse', 'affix_patch_suspected'],
    [{ code: 'IDENTITY_UNRESOLVED', message: '无法确定物品身份' }, { stage: 'identity' }, 'model', 'parse_failed'],
    [{ code: 'QUERY_TOO_COMPLEX', message: '查询条件过多' }, { stage: 'query' }, 'query', 'query_too_complex'],
    [{ code: 'NETWORK_ERROR', message: '连接交易接口超时', details: { timeout: true } }, { stage: 'query' }, 'query', 'trade_api_timeout'],
    [{ code: 'ACCESS_DENIED', message: '交易网站拒绝访问', details: { status: 403 } }, { stage: 'query' }, 'query', 'trade_api_http_error'],
    [{ code: 'NETWORK_ERROR', message: '无法连接国际服交易接口：ERR_CONNECTION_RESET' }, { stage: 'query' }, 'query', 'network_error'],
    [{ code: 'SOMETHING_NEW', message: '未知异常' }, { stage: 'ipc' }, 'unknown', 'unknown']
  ]

  const seenReasons = new Set()
  for (const [error, ctx, expectedStage, expectedReason] of cases) {
    const result = classifyPriceCheckFailure(error, ctx)
    assert.equal(result.stage, expectedStage, `stage mismatch for ${expectedReason}`)
    assert.equal(result.reason, expectedReason, `reason mismatch for ${expectedReason}`)
    seenReasons.add(result.reason)
  }
  assert.deepEqual(seenReasons, ALLOWED_PRICE_CHECK_FAILURE_REASONS)
})

test('hasSuspectedAffixPatchText 对原生 PoE 1 简繁英文本零误报，对非原生补丁文本命中', () => {
  const nativeCnDetailed = [
    '物品类别: 戒指',
    '稀 有 度: 稀有',
    '暴风 指环',
    '紫晶戒指',
    '--------',
    '{ 前缀属性 "坚毅之" (等阶: 1) — 生命 }',
    '+75 最大生命'
  ].join('\n')
  const nativeEnDetailed = [
    'Item Class: Rings',
    'Rarity: Rare',
    'Storm Band',
    'Amethyst Ring',
    '--------',
    '{ Prefix Modifier "Virile" (Tier: 1) — Life }',
    '+75 to maximum Life'
  ].join('\n')
  assert.equal(hasSuspectedAffixPatchText(nativeCnDetailed), false)
  assert.equal(hasSuspectedAffixPatchText(nativeEnDetailed), false)
  // PoE 原生内建尖括号标签（如地图词缀中的 <magic>{{...}}）绝不误报
  assert.equal(hasSuspectedAffixPatchText('稀有度: 稀有\n<magic>{{冰冷抗性}}\n<default>{普通}\n<unique>{传奇}\n<corrupted>{已腐化}'), false)
  assert.equal(hasSuspectedAffixPatchText('▲【T1】+75 最大生命'), true)
  assert.equal(hasSuspectedAffixPatchText('<color=#ffd700>+75 最大生命</color>'), true)
  assert.equal(hasSuspectedAffixPatchText('<size=16>+75 最大生命</size>'), true)
})

test('buildPriceCheckErrorGuide 对 affix_patch_suspected 严格中性客观无说教文案，其余动作精准匹配', () => {
  const patchGuide = buildPriceCheckErrorGuide({
    error: { code: 'AFFIX_PATCH_SUSPECTED', message: '解析失败' },
    failureReason: 'affix_patch_suspected'
  })
  assert.equal(patchGuide.reason, 'affix_patch_suspected')
  assert.equal(patchGuide.primaryAction, null)
  assert.equal(patchGuide.secondaryAction, null)
  assert.equal(patchGuide.preferReport, true)
  assert.doesNotMatch(patchGuide.message, /建议|还原|停用|更换|卸载|移除|关闭补丁/)

  const mismatchGuide = buildPriceCheckErrorGuide({
    error: { code: 'server-mismatch', details: { detectedServerId: 'international', detectedServerLabel: '国际服' } },
    currentServerId: 'cn'
  })
  assert.equal(mismatchGuide.reason, 'server_mismatch')
  assert.equal(mismatchGuide.primaryAction?.type, 'switch-server')
  assert.equal(mismatchGuide.primaryAction?.targetServerId, 'international')
  assert.match(mismatchGuide.primaryAction?.label || '', /切换至国际服并重启/)

  const emptyGuide = buildPriceCheckErrorGuide({
    error: { code: 'CLIPBOARD_CAPTURE_EMPTY', message: '没有从游戏捕获到物品' }
  })
  assert.equal(emptyGuide.primaryAction?.type, 'close-return-game')
  assert.equal(emptyGuide.primaryAction?.label, '关闭并返回游戏')

  const timeoutWithLastText = buildPriceCheckErrorGuide({
    error: { code: 'NETWORK_ERROR', message: '请求超时', details: { timeout: true } },
    hasModel: false,
    hasLastItemText: true
  })
  assert.equal(timeoutWithLastText.primaryAction?.type, 'retry-capture')
  assert.equal(timeoutWithLastText.primaryAction?.label, '重试')

  const timeoutWithoutText = buildPriceCheckErrorGuide({
    error: { code: 'NETWORK_ERROR', message: '请求超时', details: { timeout: true } },
    hasModel: false,
    hasLastItemText: false
  })
  assert.equal(timeoutWithoutText.primaryAction?.type, 'close-return-game')

  const authGuide = buildPriceCheckErrorGuide({
    error: { code: 'SESSION_EXPIRED', message: '登录会话已失效' }
  })
  assert.equal(authGuide.primaryAction?.type, 'open-account')
})

// =====================================================================
// 模块 C：P0-4 热键冲突零原文明细上报与一键换安全备选键
// =====================================================================

test('sanitizeShortcutRegistrationEvent 严格零按键原文，createShortcutFailureTracker 共享去重上报', () => {
  const raw = {
    event_id: '550e8400-e29b-41d4-a716-446655440000',
    occurred_at: '2026-12-24T04:00:00.000Z',
    client_version: '2.7.0',
    feature_key: 'end',
    reason: 'occupied',
    is_default_key: true,
    accelerator: 'Alt+3',
    extraSecret: 'must-be-dropped'
  }
  const sanitized = sanitizeShortcutRegistrationEvent(raw)
  assert.deepEqual(Object.keys(sanitized).sort(), [
    'client_version', 'event_id', 'feature_key', 'is_default_key', 'occurred_at', 'reason'
  ])
  assert.equal(Object.hasOwn(sanitized, 'accelerator'), false)
  assert.equal(JSON.stringify(sanitized).includes('Alt+3'), false)

  assert.equal(isDefaultShortcutAccelerator('end', 'Alt+3'), true)
  assert.equal(isDefaultShortcutAccelerator('end', 'alt+3'), true)
  assert.equal(isDefaultShortcutAccelerator('end', 'Alt+4'), false)
  assert.equal(isDefaultShortcutAccelerator('priceCheck', 'Alt+3'), false)

  const recordedErrors = []
  const recordedRegEvents = []
  const tracker = createShortcutFailureTracker({
    onboardingTelemetry: {
      recordError: code => recordedErrors.push(code),
      recordShortcutRegistrationFailure: payload => recordedRegEvents.push(payload)
    }
  })

  const failureResult = {
    success: false,
    failed: ['Alt+3'],
    failedDetails: [{ key: 'end', accelerator: 'Alt+3', reason: 'occupied' }]
  }
  tracker.recordConfirmedFailure(failureResult)
  tracker.recordConfirmedFailure(failureResult) // 同会话去重，不重复记

  assert.deepEqual(recordedErrors, ['SHORTCUT_FAILED'])
  assert.deepEqual(recordedRegEvents, [
    { featureKey: 'end', reason: 'occupied', isDefaultKey: true }
  ])
})

test('pickSafeAlternativeShortcut 避开已配键、失败键与保留键，给出低冲突候选', () => {
  const current = {
    end: 'Alt+3',
    priceCheck: 'Alt+D',
    itemStart: 'Alt+4'
  }
  assert.equal(pickSafeAlternativeShortcut('end', current, ['Alt+3']), 'Alt+5')
  assert.equal(pickSafeAlternativeShortcut('end', current, ['Alt+3', 'Alt+5']), 'Alt+Shift+3')

  const priceCheckCandidates = getSafeAlternativeShortcuts('priceCheck', current, ['Alt+D', 'Alt+G'])
  assert.equal(priceCheckCandidates[0], 'Alt+Q')
  assert.equal(priceCheckCandidates.includes('Alt+D'), false)
  assert.equal(priceCheckCandidates.includes('Ctrl+C'), false)
})

test('一键换安全备选键按候选池顺序尝试注册并在首个成功即返回，全占时温和提示', async () => {
  const attempts = []
  const currentShortcuts = { end: 'Alt+3', priceCheck: 'Alt+D' }
  const okRes = await replaceShortcutWithSafeAlternative('end', {
    currentShortcuts,
    failedAccelerators: ['Alt+3'],
    commit: async (key, acc) => {
      attempts.push([key, acc])
      if (acc === 'Alt+4') throw new Error('occupied')
      return acc
    }
  })
  assert.equal(okRes.success, true)
  assert.equal(okRes.accelerator, 'Alt+5')
  assert.deepEqual(attempts, [['end', 'Alt+4'], ['end', 'Alt+5']])

  const exhaustedRes = await replaceShortcutWithSafeAlternative('end', {
    currentShortcuts,
    failedAccelerators: ['Alt+3'],
    commit: async () => { throw new Error('all occupied') }
  })
  assert.equal(exhaustedRes.success, false)
  assert.equal(exhaustedRes.exhausted, true)
  assert.match(exhaustedRes.error, /手动录入/)
})

// =====================================================================
// 模块 D：OCR 冷却、提权去重（排除 UAC 取消）、27 项目录、client_kind、32 KiB 装包回执
// =====================================================================

test('OnboardingTelemetryService：OCR 冷却限流、ELEVATION_BLOCKED 去重且绝不计入 UAC 取消、5s 查价节流', () => {
  let clock = Date.parse('2026-12-24T04:00:00.000Z')
  const service = new OnboardingTelemetryService({
    config: { baseUrl: 'https://api.example.com' },
    auth: { getSession: async () => ({ accessToken: 'tok' }), invalidate() {} },
    clientVersion: '2.7.0',
    runtimeMode: 'packaged',
    now: () => clock
  })

  // 1) OCR_FAILED：同一模块 60 秒内最多计 1 次、单会话上限 10 次；不同模块互不阻塞
  assert.equal(service.recordOcrFailure('mechanicRoller', 'OCR_INIT_TIMEOUT'), true)
  assert.equal(service.recordOcrFailure('mechanicRoller', 'OCR_FAILED'), false) // 60s 内冷却
  assert.equal(service.recordOcrFailure('bag', 'TEMPLATE_MATCH_FAILED'), true) // 另一模块放行
  for (let i = 0; i < 12; i += 1) {
    clock += 61_000
    service.recordOcrFailure('mechanicRoller', 'OCR_FAILED')
  }
  const ocrEntry = [...service.errors.values()].find(e => e.code === 'OCR_FAILED')
  // mechanicRoller 最多 10 次 + bag 1 次 = 11
  assert.equal(ocrEntry?.count, 11)

  // RapidOCR 初始化超时被识别为 OCR 失败
  assert.equal(shouldRecordMechanicOcrFailure({ errorCode: 'OCR_INIT_TIMEOUT', error: 'RapidOCR 启动超时' }), true)
  assert.equal(shouldRecordMechanicOcrFailure({ errorCode: 'ELEVATION_CANCELLED' }), false)

  // 2) ELEVATION_BLOCKED：按 (source, reason) 会话去重；用户取消 UAC 绝不计入
  assert.equal(service.recordElevationBlocked('elevatedHotkeyEnsurer', 'ELEVATION_CANCELLED'), false)
  assert.equal(service.recordElevationBlocked('windowActivation', 'USER_CANCELLED'), false)
  assert.equal(service.recordElevationBlocked('bag', 'uac_cancelled'), false)
  assert.equal(service.recordElevationBlocked('broker', 'av_blocked'), true)
  assert.equal(service.recordElevationBlocked('broker', 'av_blocked'), false) // 同 source+reason 去重
  assert.equal(service.recordElevationBlocked('clipboardCapture', 'uipi_denied'), true)
  const elevEntry = [...service.errors.values()].find(e => e.code === 'ELEVATION_BLOCKED')
  assert.equal(elevEntry?.count, 2)

  // 3) 查价失败明细：5 秒内同一 (stage, reason) 节流，不同原因放行，且绝不携带物品文本
  assert.equal(service.recordPriceCheckFailure({ serverMode: 'cn', stage: 'capture', reason: 'clipboard_empty', itemText: 'secret-item' }), true)
  assert.equal(service.recordPriceCheckFailure({ serverMode: 'cn', stage: 'capture', reason: 'clipboard_empty' }), false)
  assert.equal(service.recordPriceCheckFailure({ serverMode: 'cn', stage: 'query', reason: 'trade_api_timeout' }), true)
  clock += 5_100
  assert.equal(service.recordPriceCheckFailure({ serverMode: 'cn', stage: 'capture', reason: 'clipboard_empty' }), true)
  assert.equal(service.priceCheckFailureEvents.size, 3)
  for (const event of service.priceCheckFailureEvents.values()) {
    assert.equal(Object.hasOwn(event, 'itemText'), false)
    assert.equal(JSON.stringify(event).includes('secret-item'), false)
  }
})

test('createElevatedHotkeyEnsurer 仅在真实拦截/不可用时上报 onElevationBlocked，UAC 取消绝不上报', async () => {
  const blocked = []
  let nextError = Object.assign(new Error('用户取消了 UAC'), { code: 'ELEVATION_CANCELLED', details: { winError: 1223 } })
  const broker = {
    hasActiveConnection: () => false,
    isCurrentProcessElevated: async () => false,
    shouldUseElevatedHost: async () => true,
    ensureConnected: async () => { throw nextError }
  }
  const shortcuts = {
    getScopeState: () => ({ gameForeground: true, captureSuspended: false, intended: ['Alt+3'], processId: 1001 })
  }
  const ensurer = createElevatedHotkeyEnsurer({
    broker,
    shortcuts,
    onElevationBlocked: reason => blocked.push(reason)
  })

  const cancelRes = await ensurer.ensureForForeground({ gameForeground: true, gamePid: 1001 })
  assert.equal(cancelRes.action, 'cancelled')
  assert.deepEqual(blocked, [])

  ensurer.resetSuppression()
  nextError = Object.assign(new Error('杀软拦截'), { code: 'ELEVATION_BLOCKED_BY_AV' })
  const avRes = await ensurer.ensureForForeground({ gameForeground: true, gamePid: 1002 })
  assert.equal(avRes.action, 'blocked')
  assert.deepEqual(blocked, ['av_blocked'])
})

test('27 项功能目录含 game_localization 与 market_localization，detectGameClientKind 准确区分客户端形态', () => {
  assert.equal(FEATURE_USAGE_CATALOG.length, 27)
  assert.equal(ALLOWED_FEATURE_IDS.size, 27)
  assert.deepEqual(FEATURE_USAGE_BY_ID.game_localization, {
    featureId: 'game_localization',
    label: '游戏汉化',
    group: 'utility'
  })
  assert.deepEqual(FEATURE_USAGE_BY_ID.market_localization, {
    featureId: 'market_localization',
    label: '市集翻译',
    group: 'trade'
  })

  assert.equal(ALLOWED_ONBOARDING_CLIENT_KINDS.size, 4)
  assert.equal(normalizeOnboardingClientKind('steam'), 'steam')
  assert.equal(normalizeOnboardingClientKind('invalid'), 'unknown')

  assert.equal(detectGameClientKind({
    serverId: 'cn',
    executablePath: 'D:\\WeGameApps\\rail_apps\\PathOfExile\\PathOfExileTencent.exe',
    processName: 'PathOfExileTencent.exe'
  }), 'wegame_cn')
  assert.equal(detectGameClientKind({
    serverId: 'international',
    executablePath: 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Path of Exile\\PathOfExileSteam.exe',
    processName: 'PathOfExileSteam.exe'
  }), 'steam')
  assert.equal(detectGameClientKind({
    serverId: 'international',
    executablePath: 'C:\\Games\\Path of Exile\\PathOfExile_x64.exe',
    processName: 'PathOfExile_x64.exe'
  }), 'standalone')
  assert.equal(detectGameClientKind({}), 'unknown')
})

test('OnboardingTelemetryService 32 KiB (<30 KiB) 装包、env.client_kind 保护及新回执清理闭环', async (t) => {
  const dir = await makeTempDir(t, 'poe-onboard-batch-')
  let clock = Date.parse('2026-12-24T04:00:00.000Z')
  const sentRequests = []

  const service = new OnboardingTelemetryService({
    config: { baseUrl: 'https://api.example.com' },
    auth: { getSession: async () => ({ accessToken: 'tok' }), invalidate() {} },
    clientVersion: '2.7.0',
    runtimeMode: 'packaged',
    userDataPath: dir,
    now: () => clock,
    priceCheckFailureThrottleMs: 0,
    fetchImpl: async (_url, options) => {
      const bodyStr = options.body
      const byteLen = Buffer.byteLength(bodyStr, 'utf8')
      assert.ok(byteLen < 30 * 1024, `batch exceeded 30 KiB: ${byteLen}`)
      const parsed = JSON.parse(bodyStr)
      sentRequests.push(parsed)
      return {
        ok: true,
        status: 200,
        json: async () => ({
          acceptedPriceCheckFailureEventIds: (parsed.price_check_failure_events || []).map(e => e.event_id),
          acceptedShortcutRegistrationEventIds: (parsed.shortcut_registration_events || []).map(e => e.event_id)
        })
      }
    }
  })

  // env.client_kind 更新且不被 unknown 覆盖
  assert.equal(service.updateEnv({ screen_resolution: '1920x1080', client_kind: 'steam' }), true)
  assert.equal(service.updateEnv({ client_kind: 'unknown' }), false)
  assert.equal(service.envCurrent.client_kind, 'steam')

  // 压入 65 条查价失败事件与 12 条热键注册失败事件（测试分批 <=50 且 <30 KiB）
  for (let i = 0; i < 65; i += 1) {
    clock += 10
    service.recordPriceCheckFailure({ serverMode: 'international', stage: 'query', reason: 'trade_api_timeout' })
  }
  for (let i = 0; i < 12; i += 1) {
    clock += 10
    service.recordShortcutRegistrationFailure({ featureKey: 'end', reason: 'occupied', isDefaultKey: true })
  }

  assert.equal(service.priceCheckFailureEvents.size, 65)
  assert.equal(service.shortcutRegistrationEvents.size, 12)

  // 落盘后可完整恢复
  await service.persistNow()
  const store = new OnboardingTelemetryStateStore({ userDataPath: dir, config: { baseUrl: 'https://api.example.com' } })
  const persisted = await store.read()
  assert.equal(persisted.priceCheckFailureEvents.size, 65)
  assert.equal(persisted.shortcutRegistrationEvents.size, 12)
  assert.equal(persisted.env.current.client_kind, 'steam')

  // 执行全量 flush，校验 env.client_kind、分批 <=50、零 accelerator 字段、以及回执清空本地队列
  const ok = await service.flush({ drainAll: true, resolveEnv: false })
  assert.equal(ok, true)
  assert.equal(service.priceCheckFailureEvents.size, 0)
  assert.equal(service.shortcutRegistrationEvents.size, 0)

  const envReq = sentRequests.find(r => r.env)
  assert.equal(envReq?.env?.client_kind, 'steam')

  const pcReqs = sentRequests.filter(r => Array.isArray(r.price_check_failure_events))
  assert.equal(pcReqs.length, 2)
  assert.equal(pcReqs[0].price_check_failure_events.length, 50)
  assert.equal(pcReqs[1].price_check_failure_events.length, 15)

  const scReqs = sentRequests.filter(r => Array.isArray(r.shortcut_registration_events))
  assert.equal(scReqs.length, 1)
  assert.equal(scReqs[0].shortcut_registration_events.length, 12)
  for (const ev of scReqs[0].shortcut_registration_events) {
    assert.equal(Object.hasOwn(ev, 'accelerator'), false)
    assert.equal(ev.feature_key, 'end')
    assert.equal(ev.reason, 'occupied')
    assert.equal(ev.is_default_key, true)
  }

  // sanitizePriceCheckFailureEvent 拒绝非法值
  assert.equal(sanitizePriceCheckFailureEvent({
    event_id: '550e8400-e29b-41d4-a716-446655440000',
    occurred_at: '2026-12-24T04:00:00.000Z',
    client_version: '2.7.0',
    server_mode: 'cn',
    stage: 'capture',
    reason: 'not_a_real_reason'
  }), null)
})

// =====================================================================
// 盲审 P0/P1/P2 定向回归测试（集成链路闭环）
// =====================================================================

function createStubOverlay() {
  let current = null
  const closeReasons = []
  return {
    closeReasons,
    create(snapshot) { current = structuredClone(snapshot) },
    update(patch) { current = { ...(current || {}), ...structuredClone(patch) } },
    getState() { return current },
    close(reason) { closeReasons.push(reason) },
    prepare() {},
    destroy() {}
  }
}

test('[P0-2] PriceCheckService 解析含非原生补丁文本失败后显式透传 failureReason === affix_patch_suspected 到浮窗', async () => {
  const overlay = createStubOverlay()
  const telemetryEvents = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
    client: { server: { id: 'cn', label: '国服' }, search: async () => ({ id: 'q1', total: 0, result: [] }) },
    catalog: { stats: [], items: [], currencyLabels: {} },
    catalogStatus: { ready: true },
    overlay,
    onPriceCheckFailure: (ev) => telemetryEvents.push(ev)
  })
  service.runtime.enabled = true
  service.runtime.league = 'S29'

  const patchedBrokenItem = [
    '物品类别: 戒指',
    '<color=#ffd700>【T1】+80 最大生命</color>',
    '非标准乱码无法解析结构'
  ].join('\n')

  await assert.rejects(() => service.check({ league: 'S29', text: patchedBrokenItem, source: 'capture' }))
  const state = overlay.getState()
  assert.equal(state?.status, 'error')
  assert.equal(state?.failureReason, 'affix_patch_suspected')
  assert.equal(state?.failureStage, 'parse')
  assert.equal(state?.hasLastItemText, true)
  assert.equal(telemetryEvents.at(-1)?.reason, 'affix_patch_suspected')
})

test('[P0-3] PriceCheckService.retryLastCapture 复用上次捕获文本免前台复制；无文本时关闭浮窗归还焦点', async () => {
  const overlay = createStubOverlay()
  let captureCalls = 0
  let checkAttempts = 0
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
    client: {
      server: { id: 'cn', label: '国服' },
      search: async () => {
        checkAttempts += 1
        if (checkAttempts === 1) {
          throw new ChaosRecipeError(CHAOS_ERROR_CODES.NETWORK_ERROR, '连接交易接口超时', { timeout: true })
        }
        return { id: 'q2', total: 0, result: [] }
      },
      fetch: async () => ({ result: [] })
    },
    catalog: { stats: [], items: [], currencyLabels: {} },
    catalogStatus: { ready: true },
    overlay,
    captureClipboard: async () => {
      captureCalls += 1
      return '物品类别: 通货\n稀 有 度: 通货\n混沌石'
    }
  })
  service.runtime.enabled = true
  service.runtime.league = 'S29'
  service.runtime.queryImmediately = true

  // 1) 首次查询失败后清空 model 模拟尚无 model 的网络/超时失败场景，retryLastCapture 必须直接按 lastItemText 重试且不触发二次 captureClipboard
  service.lastItemText = '物品类别: 通货\n稀 有 度: 通货\n混沌石'
  service.parse = () => ({
    item: { name: '混沌石', baseType: '混沌石', rarity: '通货', category: 'currency' },
    identity: { type: '混沌石', category: 'currency' },
    facts: {},
    stats: [],
    properties: [],
    unknownStats: []
  })
  service.callRule = (name, ...args) => {
    if (name === 'sanitizePriceCheckOptions') return args[0] || {}
    if (name === 'buildOfficialTradeQuery') return { query: { type: '混沌石' } }
    if (name === 'sanitizePriceCheckModel') return args[0]
    return {}
  }

  await assert.rejects(() => service.check({ league: 'S29', text: service.lastItemText, execute: true, queryImmediately: true }))
  assert.equal(overlay.getState()?.failureReason, 'trade_api_timeout')
  assert.equal(overlay.getState()?.hasLastItemText, true)

  // 模拟无 model 状态下的重试（不应调用 captureClipboard）
  service.latest = null
  overlay.update({ model: null })
  const retried = await service.retryLastCapture()
  assert.equal(captureCalls, 0)
  assert.equal(retried.result.queryId, 'q2')

  // 2) 无 lastItemText（如 clipboard_empty）时关闭浮窗归还游戏焦点，绝不调用 captureClipboard
  service.latest = null
  service.lastItemText = ''
  overlay.create({ status: 'error', error: { code: 'CLIPBOARD_CAPTURE_EMPTY', message: '未读取到物品文本' } })
  const closedRes = await service.retryLastCapture()
  assert.equal(captureCalls, 0)
  assert.equal(closedRes.closed, true)
  assert.equal(overlay.closeReasons.length, 1)
})

test('[P1-4] PriceCheckService 捕获 GAME_NOT_FOREGROUND 时探测到另一区服客户端则转换为 server-mismatch', async () => {
  const overlay = createStubOverlay()
  const telemetryEvents = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
    client: { server: { id: 'cn', label: '国服' } },
    catalog: { stats: [], items: [], currencyLabels: {} },
    catalogStatus: { ready: true },
    overlay,
    captureClipboard: async () => {
      throw new ChaosRecipeError(CHAOS_ERROR_CODES.GAME_NOT_FOREGROUND, '游戏窗口当前不在前台', { exitCode: 23 })
    },
    detectServerMismatch: async () => ({
      mismatch: true,
      currentServerId: 'cn',
      detectedServerId: 'international',
      detectedServerLabel: '国际服',
      windowTitle: 'Path of Exile',
      processName: 'PathOfExileSteam.exe'
    }),
    onPriceCheckFailure: (ev) => telemetryEvents.push(ev)
  })
  service.runtime.enabled = true
  service.runtime.league = 'S29'

  await assert.rejects(
    () => service.captureAndCheck({ league: 'S29', queryImmediately: true }),
    error => error.code === 'server-mismatch' && error.details?.detectedServerId === 'international'
  )
  const state = overlay.getState()
  assert.equal(state?.status, 'error')
  assert.equal(state?.error?.code, 'server-mismatch')
  assert.equal(state?.error?.details?.detectedServerId, 'international')
  assert.equal(state?.failureReason, 'server_mismatch')
  assert.equal(telemetryEvents.at(-1)?.reason, 'server_mismatch')

  const guide = buildPriceCheckErrorGuide({
    error: state.error,
    failureReason: state.failureReason,
    currentServerId: 'cn'
  })
  assert.equal(guide.primaryAction?.type, 'switch-server')
  assert.equal(guide.primaryAction?.targetServerId, 'international')
})

test('[P1-1] 向导未确认期间抑制 SERVER_MISMATCH 遥测，确认后同会话可正常补记且不重复广播', async () => {
  const systemSrc = fs.readFileSync(new URL('../electron/modules/ipc/system.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(systemSrc, /let lastRecordedMismatchSignature = ''/)
  assert.match(systemSrc, /const onServerConfirmed = \(\) =>/)

  const sentToRenderer = []
  const recordedErrors = []
  let confirmed = false
  const handlers = new Map()
  const mismatchObj = {
    mismatch: true,
    currentServerId: 'cn',
    detectedServerId: 'international',
    windowTitle: 'Path of Exile',
    processName: 'PathOfExileSteam.exe'
  }
  const transformed = systemSrc
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\n/gm, '')
    .replace('export function registerSystemHandlers', 'function registerSystemHandlers')
  const sandbox = {
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on: () => {} },
    app: { getPath: () => os.tmpdir(), getVersion: () => '2.7.0' },
    dialog: {},
    screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ scaleFactor: 1 }), on: () => {} },
    process,
    Buffer,
    JSON,
    Boolean,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    Promise,
    createCachedGameDpiDetector: (fn) => Object.assign(fn, { invalidate: () => {} }),
    detectGameDpi: async () => ({ found: false, serverMismatch: mismatchObj }),
    detectGameClientKind: () => 'unknown',
    mapGameDpiDisplayMode: () => 'unknown',
    formatPrimaryDisplayPhysicalResolution: () => '',
    detectAdministrator: async () => false,
    createStartupHealth: async () => ({ items: [] }),
    normalizeDiagnosticTier: t => t,
    extractDiagnosticsSummary: () => ({}),
    exportDiagnosticsFile: async () => ({}),
    sanitizeStartupReport: () => null,
    collectSystemDiagnostics: async () => ({}),
    HEALTH_OPERATIONS: {},
    healthReasonCode: () => ''
  }
  vm.createContext(sandbox)
  vm.runInContext(`${transformed}\nglobalThis.__reg = registerSystemHandlers`, sandbox)
  const api = sandbox.__reg(
    { detectPythonPath: () => '' },
    { getTitles: () => [], getProcessNames: () => [] },
    null,
    null,
    null,
    {
      server: { id: 'cn' },
      isServerConfirmed: () => confirmed,
      getMainWindow: () => ({
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          send: (ch, payload) => sentToRenderer.push({ ch, payload })
        }
      }),
      onboardingTelemetry: {
        recordError: code => recordedErrors.push(code),
        recordMilestone: () => {},
        updateEnv: () => {}
      }
    }
  )

  // 1) 向导开启（confirmed=false）：推送给前端，但绝不记 SERVER_MISMATCH 遥测
  await api.refreshGameDpi({ force: true })
  assert.equal(sentToRenderer.length, 1)
  assert.deepEqual(recordedErrors, [])

  // 2) 关闭向导确认区服后（confirmed=true）：即使游戏标题未变，onServerConfirmed 与后续 detectDpi 都能补记且仅记 1 次
  confirmed = true
  assert.equal(api.onServerConfirmed(), true)
  assert.deepEqual(recordedErrors, ['SERVER_MISMATCH'])
  await api.refreshGameDpi({ force: true })
  assert.deepEqual(recordedErrors, ['SERVER_MISMATCH'])
  assert.equal(sentToRenderer.length, 1) // 前端去重未重复推送
})

test('[P1-3] probeShortcutAvailability 在前台门禁关闭注册态下仍实时探测 OS 占用且零污染冲突/遥测', async () => {
  const registered = new Map()
  const calls = []
  const occupiedInOs = new Set(['Alt+4'])
  const gs = {
    register(acc, cb) {
      calls.push(['register', acc])
      if (occupiedInOs.has(acc)) return false
      registered.set(acc, cb)
      return true
    },
    unregister(acc) {
      calls.push(['unregister', acc])
      registered.delete(acc)
    }
  }
  const mgrSrc = fs.readFileSync(new URL('../electron/modules/shortcuts/manager.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\n/gm, '')
    .replaceAll('export function ', 'function ')
    .replaceAll('export const ', 'const ')
  const mgrSandbox = {
    console,
    globalShortcut: gs,
    toElectronAccelerator,
    Map, Set, Object, Boolean, String, Array, JSON, Error, Number, RegExp, Promise
  }
  vm.createContext(mgrSandbox)
  vm.runInContext(`${mgrSrc}\nglobalThis.__mgr = { setScopeEnabled, setScopeActive, setConfiguredShortcuts, getScopeState, probeShortcutAvailability }`, mgrSandbox)
  const mgr = mgrSandbox.__mgr

  // 门禁开启且游戏未在前台（典型在主窗口点击一键换键场景）
  mgr.setScopeEnabled(true)
  mgr.setScopeActive(false)
  const before = mgr.getScopeState()

  // 被 OS 占用的候选键返回 available: false
  const occupiedProbe = mgr.probeShortcutAvailability('Alt+4')
  assert.equal(occupiedProbe.available, false)
  assert.equal(occupiedProbe.reason, 'occupied')

  // OS 可用的候选键执行瞬时 register -> 立即 unregister，返回 available: true 且不留驻注册
  const freeProbe = mgr.probeShortcutAvailability('Alt+5')
  assert.equal(freeProbe.available, true)
  assert.equal(registered.has('Alt+5'), false)
  assert.deepEqual(calls.slice(-2), [['register', 'Alt+5'], ['unregister', 'Alt+5']])

  // 探测绝不改变状态版本或失败列表
  const after = mgr.getScopeState()
  assert.equal(after.revision, before.revision)
  assert.deepEqual(after.failedDetails, before.failedDetails)

  // silent 模式 init-shortcuts-from-settings 绝不写入 SHORTCUT_FAILED 遥测
  const ipcHandlers = new Map()
  const telemetryErrors = []
  const regEvents = []
  const ipcSrc = fs.readFileSync(new URL('../electron/modules/ipc/shortcut.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    .replace(/^import[\s\S]*?from ['"][^'"]+['"]\n/gm, '')
    .replace('export function registerShortcutHandlers', 'function registerShortcutHandlers')
  const ipcSandbox = {
    ipcMain: { handle: (ch, fn) => ipcHandlers.set(ch, fn) },
    isDefaultShortcutAccelerator,
    Map, Set, Object, Boolean, String, Array, Number, Promise
  }
  vm.createContext(ipcSandbox)
  vm.runInContext(`${ipcSrc}\nglobalThis.__reg = registerShortcutHandlers`, ipcSandbox)
  ipcSandbox.__reg(
    {
      ...mgr,
      registerConfiguredShortcut: () => ({ success: false, failed: ['Alt+4'] }),
      unregisterConfiguredShortcut: () => ({ success: true }),
      setCaptureSuspended: () => ({ success: true }),
      registerGlobalShortcut: () => false,
      unregisterGlobalShortcut: () => true
    },
    { getMainWindow: () => null },
    {
      onboardingTelemetry: {
        recordError: c => telemetryErrors.push(c),
        recordShortcutRegistrationFailure: e => regEvents.push(e)
      }
    }
  )

  mgr.setScopeEnabled(false)
  const silentRes = await ipcHandlers.get('init-shortcuts-from-settings')({}, { end: 'Alt+4' }, { targetKey: 'end', silent: true })
  assert.equal(silentRes.success, false)
  assert.deepEqual(telemetryErrors, [])
  assert.deepEqual(regEvents, [])

  // replaceShortcutWithSafeAlternative 配合 probe 跳过占用键，全部耗尽时触发 onExhausted 且不调用 commit
  let exhaustedCalled = 0
  let commitCalls = 0
  const exhausted = await replaceShortcutWithSafeAlternative('end', {
    currentShortcuts: { end: 'Alt+3' },
    failedAccelerators: ['Alt+3'],
    probe: async () => ({ available: false, reason: 'occupied' }),
    onExhausted: () => { exhaustedCalled += 1 },
    commit: async () => { commitCalls += 1 }
  })
  assert.equal(exhausted.success, false)
  assert.equal(exhausted.exhausted, true)
  assert.equal(commitCalls, 0)
  assert.equal(exhaustedCalled, 1)
})

test('[P1-5] MarketLocalizationService 仅在 active 状态上报 1 次 market_localization，waiting 不提前计数', async (t) => {
  const dir = await makeTempDir(t, 'poe-mkt-loc-')
  const recorded = []
  let processes = []
  let hostState = 'active'
  const service = new MarketLocalizationService({
    serverId: 'international',
    localization: { getStatus: () => ({ client: { gameDirectory: dir, kind: 'steam' }, installed: { active: true } }) },
    storageRoot: dir,
    executable: 'helper.exe',
    catalogPath: path.join(dir, 'catalog.json'),
    featureUsage: { record: payload => recorded.push(payload) },
    processProbe: async () => processes,
    hostFactory: () => ({
      request: async () => ({ state: hostState, mode: 'steam', pid: 4242 }),
      close: async () => {}
    }),
    setTimeoutFn: () => ({ unref() {} }),
    clearTimeoutFn: () => {}
  })
  service.prepareConfiguration = async () => {
    service.managed = { gameDirectory: dir, mode: 'steam' }
    service.rules = {}
  }

  // 1) enable 进入 waiting：不提前记账
  await service.enable({ persist: true })
  assert.equal(service.getStatus().state, 'waiting')
  assert.equal(recorded.length, 0)

  // 2) 游戏启动后 tick 进入 active：记账 1 次
  processes = [4242]
  await service.tick(service.generation)
  assert.equal(service.getStatus().state, 'active')
  assert.deepEqual(recorded, [{ featureId: 'market_localization' }])

  // 3) 后续 status 轮询同 PID 仍为 active：去重不双计
  await service.tick(service.generation)
  assert.equal(recorded.length, 1)
})

test('[P2-2] ELEVATION_BLOCKED_BY_AV 不重复计入 PRICE_CHECK_FAILED', () => {
  const telemetryErrors = []
  const pcEvents = []
  const service = new PriceCheckService({
    auth: { getStatus: () => ({ authenticated: true, accountName: 'tester' }) },
    client: { server: { id: 'cn', label: '国服' } },
    catalog: { stats: [], items: [], currencyLabels: {} },
    catalogStatus: { ready: true },
    onTelemetryError: code => telemetryErrors.push(code),
    onPriceCheckFailure: ev => pcEvents.push(ev)
  })
  const avError = new ChaosRecipeError('ELEVATION_BLOCKED_BY_AV', '杀软拦截提权请求', { originalCode: 'ELEVATION_BLOCKED_BY_AV' })
  service.reportFailureTelemetry('capture', avError)
  assert.deepEqual(telemetryErrors, [])
  assert.deepEqual(pcEvents, [])

  const captureSrc = fs.readFileSync(new URL('../electron/modules/priceCheck/clipboardCapture.js', import.meta.url), 'utf8')
  assert.match(captureSrc, /const preservedCode = error\.code === 'ELEVATION_BLOCKED_BY_AV'/)
})
