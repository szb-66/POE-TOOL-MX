import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createPinia, setActivePinia } from 'pinia'
import { FileWatcher } from '../electron/modules/watcher/fileWatcher.js'
import { writeJsonFileSyncSafe, writeTempJsonSync } from '../electron/modules/watcher/tempJsonFile.js'
import { classifyDiagnosticError, classifyDiagnosticStage } from '../src/utils/diagnostics.js'
import { electronApi } from '../src/api/electron.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MOCK_USER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-temp-config-electron-'))
const mockElectronState = {
  isPackaged: false,
  userDataDir: MOCK_USER_DATA_DIR,
  ipcHandlers: new Map()
}

globalThis.__POE_TEMP_CONFIG_TEST_ELECTRON__ = mockElectronState

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return { shortCircuit: true, url: 'mock:electron' }
    }
    if (specifier.startsWith('@/')) {
      const target = path.join(ROOT, 'src', specifier.slice(2))
      const resolvedPath = fs.existsSync(target) ? target : `${target}.js`
      return { shortCircuit: true, url: `file:///${resolvedPath.replace(/\\/g, '/')}` }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:electron') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          const state = globalThis.__POE_TEMP_CONFIG_TEST_ELECTRON__
          export const app = {
            get isPackaged() { return state.isPackaged },
            getPath: () => state.userDataDir,
            getAppPath: () => ${JSON.stringify(ROOT)}
          }
          export const ipcMain = {
            handle: (channel, fn) => state.ipcHandlers.set(channel, fn),
            removeHandler: (channel) => state.ipcHandlers.delete(channel),
            on: () => {}
          }
          export const screen = {
            getAllDisplays: () => [{ id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }],
            dipToScreenPoint: (p) => p,
            getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })
          }
          export const nativeImage = {
            createFromPath: () => ({ isEmpty: () => false, getSize: () => ({ width: 100, height: 40 }) })
          }
          export default { app, ipcMain, screen, nativeImage }
        `
      }
    }
    return nextLoad(url, context)
  }
})

const { InterfaceDetectionCoordinator } = await import('../electron/modules/interfaceDetection/coordinator.js')
const { BagRuntimeController } = await import('../electron/modules/bag/sessionController.js')
const { StashPickupManager } = await import('../electron/modules/stashPickup/manager.js')
const { JunfengHighlightManager } = await import('../electron/modules/junfeng/manager.js')
const { ChaosRecipeAutomationManager } = await import('../electron/modules/chaosRecipe/automation.js')
const { registerCombatHandlers, updateCombatAutomationTiming } = await import('../electron/modules/ipc/combat.js')
const { FaustusManager } = await import('../electron/modules/faustus/manager.js')
const { runStashTabSelector } = await import('../electron/modules/stashTabs/service.js')

function createIsolatedTempRoot(t, label = 'temp-write') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `poe-${label}-`))
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })
  return root
}

function assertNoTmpResidue(dirPath) {
  assert.equal(fs.existsSync(dirPath), true, `目录应存在: ${dirPath}`)
  const tmpFiles = fs.readdirSync(dirPath).filter(name => name.endsWith('.tmp'))
  assert.deepEqual(tmpFiles, [], `目录内不应残留 .tmp 文件: ${tmpFiles.join(', ')}`)
}

function assertJsonFileValid(filePath, expectedCheck) {
  assert.equal(fs.existsSync(filePath), true, `配置文件应存在: ${filePath}`)
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  if (typeof expectedCheck === 'function') expectedCheck(parsed)
  assertNoTmpResidue(path.dirname(filePath))
  return parsed
}

test.after(() => {
  fs.rmSync(MOCK_USER_DATA_DIR, { recursive: true, force: true })
})

test('writeJsonFileSyncSafe / writeTempJsonSync 支持冷启动自动建目录、删目录重建与 Windows 锁退避兜底', (t) => {
  const root = createIsolatedTempRoot(t, 'safe-json')
  const coldDir = path.join(root, 'nested', 'international', 'automation')
  const fileWatcher = new FileWatcher(coldDir)
  // 确认未调用 startFileWatcher() 前目录根本不存在
  assert.equal(fs.existsSync(coldDir), false)

  const target = writeTempJsonSync(fileWatcher, 'cold_start.json', { ok: true, phase: 'cold' })
  assertJsonFileValid(target, (data) => {
    assert.deepEqual(data, { ok: true, phase: 'cold' })
  })

  // 运行中途整目录被清理删除
  fs.rmSync(coldDir, { recursive: true, force: true })
  assert.equal(fs.existsSync(coldDir), false)

  const rewritten = writeTempJsonSync(fileWatcher, 'cold_start.json', { ok: true, phase: 'rebuilt' })
  assertJsonFileValid(rewritten, (data) => {
    assert.deepEqual(data, { ok: true, phase: 'rebuilt' })
  })

  // Windows 瞬时锁 EBUSY -> EPERM -> 第 3 次 rename 成功
  let renameAttempts = 0
  const retryTarget = path.join(coldDir, 'retry_rename.json')
  const flakyFs = {
    mkdirSync: (...args) => fs.mkdirSync(...args),
    writeFileSync: (...args) => fs.writeFileSync(...args),
    unlinkSync: (...args) => fs.unlinkSync(...args),
    rmSync: (...args) => fs.rmSync(...args),
    renameSync(from, to) {
      renameAttempts += 1
      if (renameAttempts === 1) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      if (renameAttempts === 2) throw Object.assign(new Error('perm'), { code: 'EPERM' })
      return fs.renameSync(from, to)
    }
  }
  writeJsonFileSyncSafe(retryTarget, { retried: true }, { fileSystem: flakyFs, retryDelaysMs: [1, 1, 1] })
  assert.equal(renameAttempts, 3)
  assertJsonFileValid(retryTarget, (data) => assert.deepEqual(data, { retried: true }))

  // 持续 EACCES/EPERM -> 降级原地覆写且清理 .tmp 残留
  const fallbackTarget = path.join(coldDir, 'fallback_overwrite.json')
  let lockedRenameCalls = 0
  const alwaysLockedFs = {
    mkdirSync: (...args) => fs.mkdirSync(...args),
    writeFileSync: (...args) => fs.writeFileSync(...args),
    unlinkSync: (...args) => fs.unlinkSync(...args),
    rmSync: (...args) => fs.rmSync(...args),
    renameSync() {
      lockedRenameCalls += 1
      throw Object.assign(new Error('locked'), { code: 'EPERM' })
    }
  }
  writeJsonFileSyncSafe(fallbackTarget, { fallback: 'direct-write' }, { fileSystem: alwaysLockedFs, retryDelaysMs: [1, 1] })
  assert.equal(lockedRenameCalls, 3)
  assertJsonFileValid(fallbackTarget, (data) => assert.deepEqual(data, { fallback: 'direct-write' }))

  // 非锁异常（如 ENOSPC）应向上抛出并清理 .tmp 残留
  const failingTarget = path.join(coldDir, 'enospc.json')
  const enospcFs = {
    mkdirSync: (...args) => fs.mkdirSync(...args),
    writeFileSync: (...args) => fs.writeFileSync(...args),
    unlinkSync: (...args) => fs.unlinkSync(...args),
    rmSync: (...args) => fs.rmSync(...args),
    renameSync() {
      throw Object.assign(new Error('no space left'), { code: 'ENOSPC' })
    }
  }
  assert.throws(
    () => writeJsonFileSyncSafe(failingTarget, { fail: true }, { fileSystem: enospcFs, retryDelaysMs: [1] }),
    { code: 'ENOSPC' }
  )
  assertNoTmpResidue(coldDir)
})

test('全部 8 处临时目录配置写入点在冷启动缺目录与中途删目录后均自动建目录并零 .tmp 残留', async (t) => {
  const root = createIsolatedTempRoot(t, 'all-8-modules')

  async function verifyColdAndDeleted(label, runWrite) {
    const tempDir = path.join(root, label, 'exile-helper')
    const fileWatcher = new FileWatcher(tempDir)
    assert.equal(fs.existsSync(tempDir), false, `[${label}] 冷启动前目录不应存在`)

    // ① 全新冷启动（从未调用 startFileWatcher）
    await runWrite(fileWatcher, tempDir, 'cold')
    assertNoTmpResidue(tempDir)

    // ② 运行中途被系统清理工具删除整个 tempDir
    fs.rmSync(tempDir, { recursive: true, force: true })
    assert.equal(fs.existsSync(tempDir), false, `[${label}] 删除后目录不应存在`)

    await runWrite(fileWatcher, tempDir, 'after-delete')
    assertNoTmpResidue(tempDir)
  }

  // 1. InterfaceDetectionCoordinator.writeConfig (interface_detection_config.json)
  await verifyColdAndDeleted('interface-detection', async (fileWatcher, _tempDir, phase) => {
    const coordinator = new InterfaceDetectionCoordinator({
      python: { detectPythonPath: () => 'python' },
      fileWatcher,
      titleRegistryPath: path.join(root, 'interface-titles.json')
    })
    coordinator.config = { match_threshold: phase === 'cold' ? 0.81 : 0.86, templates: { inventory_title: 'inv.png' } }
    const writtenPath = coordinator.writeConfig()
    assert.equal(path.basename(writtenPath), 'interface_detection_config.json')
    assertJsonFileValid(writtenPath, (data) => {
      assert.equal(data.match_threshold, phase === 'cold' ? 0.81 : 0.86)
    })
  })

  // 2a. BagRuntimeController.startStashProcess 降级一次性子进程 (bag_stash_config.json)
  await verifyColdAndDeleted('bag-stash', async (fileWatcher, tempDir, phase) => {
    const controller = new BagRuntimeController({
      app: { isPackaged: false, getPath: () => root, getAppPath: () => ROOT },
      nativeImage: { createFromPath: () => ({ isEmpty: () => false, getSize: () => ({ width: 50, height: 20 }) }) },
      screen: {
        getAllDisplays: () => [{ id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }],
        dipToScreenPoint: (p) => p
      }
    })
    controller.moduleRunning = true
    controller.session.setReady(true, true)
    controller.bagWindowApi = {
      activateGameWindow: async () => ({ success: true }),
      describeGameActivationFailure: () => 'failed',
      updateBagStashOverlay: () => {},
      closeBagStashOverlayWindow: () => {}
    }
    controller.latestConfig = {
      module_enabled: true,
      allflame_receiver_enabled: false,
      templates: { stash_title: 's.png', inventory_title: 'i.png' },
      inventory: { startPos: { x: 100, y: 200 }, slotSize: { w: 50, h: 50 }, emptySlotThreshold: 12 },
      blacklist: [phase]
    }
    controller.ensureStashWorker = () => ({
      isAlive: () => false,
      startRun: async () => { throw new Error('force-fallback-one-shot') }
    })
    let capturedPath = ''
    controller.spawnPython = async (_py, mode, cfgPath) => {
      assert.equal(mode, 'stash')
      capturedPath = cfgPath
      assertJsonFileValid(cfgPath, (data) => {
        assert.deepEqual(data.blacklist, [phase])
      })
      throw new Error('stop-after-verify')
    }
    const res = await controller.startStashProcess({}, fileWatcher)
    assert.equal(res.success, false)
    assert.equal(path.basename(capturedPath), 'bag_stash_config.json')
    assert.equal(path.dirname(capturedPath), tempDir)
  })

  // 2b. BagRuntimeController.startBatchInventoryScan (batch_inventory_scan_<ts>.json)
  await verifyColdAndDeleted('bag-batch-scan', async (fileWatcher, tempDir, phase) => {
    const controller = new BagRuntimeController({
      app: { isPackaged: false, getPath: () => root, getAppPath: () => ROOT },
      nativeImage: { createFromPath: () => ({ isEmpty: () => false, getSize: () => ({ width: 50, height: 20 }) }) },
      screen: { getAllDisplays: () => [], dipToScreenPoint: (p) => p }
    })
    controller.bagWindowApi = {
      minimizeMainWindowForAutomation: async () => true,
      activateGameWindow: async () => ({ success: true }),
      describeGameActivationFailure: () => 'failed',
      restoreMainWindowToForeground: async () => true
    }
    let verifiedPath = ''
    controller.spawnPython = async (_py, mode, cfgPath) => {
      assert.equal(mode, 'scan')
      verifiedPath = cfgPath
      assert.match(path.basename(cfgPath), /^batch_inventory_scan_\d+\.json$/)
      assertJsonFileValid(cfgPath, (data) => {
        assert.equal(data.inventory.startPos.x, phase === 'cold' ? 120 : 240)
      })
      const child = Object.assign(new EventEmitter(), {
        stdout: Object.assign(new EventEmitter(), { setEncoding() {} }),
        stderr: Object.assign(new EventEmitter(), { setEncoding() {} }),
        kill() {}
      })
      setImmediate(() => {
        child.stdout.emit('data', 'EVENT {"event":"inventory-scan-completed","snapshot":{"slots":[]}}\n')
        child.emit('close', 0)
      })
      return child
    }
    const result = await controller.startBatchInventoryScan({}, fileWatcher, {
      inventory: {
        startPos: { x: phase === 'cold' ? 120 : 240, y: 300 },
        slotSize: { w: 52, h: 52 }
      }
    })
    assert.equal(result.success, true)
    assert.equal(path.dirname(verifiedPath), tempDir)
  })

  // 3. StashPickupManager.writeConfig (stash_pickup_config.json)
  await verifyColdAndDeleted('stash-pickup', async (fileWatcher, _tempDir, phase) => {
    const manager = new StashPickupManager({
      python: { detectPythonPath: () => 'python' },
      fileWatcher
    })
    manager.setRuntime({ calibration: { root: { phase } } })
    const writtenPath = manager.writeConfig()
    assert.equal(path.basename(writtenPath), 'stash_pickup_config.json')
    assertJsonFileValid(writtenPath, (data) => {
      assert.deepEqual(data.calibration, { root: { phase } })
    })
  })

  // 4. JunfengHighlightManager.writeConfig (junfeng_highlight_config.json)
  await verifyColdAndDeleted('junfeng', async (fileWatcher, _tempDir, phase) => {
    const manager = new JunfengHighlightManager({
      python: { detectPythonPath: () => 'python' },
      fileWatcher
    })
    manager.setRuntime({
      gridRegion: {
        left: phase === 'cold' ? 10 : 20,
        top: 30,
        right: 610,
        bottom: 580,
        displayId: '1',
        scaleFactor: 1
      }
    })
    const writtenPath = manager.writeConfig()
    assert.equal(path.basename(writtenPath), 'junfeng_highlight_config.json')
    assertJsonFileValid(writtenPath, (data) => {
      assert.equal(data.grid_region.left, phase === 'cold' ? 10 : 20)
    })
  })

  // 5. ChaosRecipeAutomationManager.spawnCurrentTab (chaos_recipe_pick_config.json)
  await verifyColdAndDeleted('chaos-recipe', async (fileWatcher, tempDir, phase) => {
    const manager = new ChaosRecipeAutomationManager({
      python: {
        detectPythonPathWithModules: () => { throw new Error('STOP_AFTER_CONFIG_WRITE') },
        detectPythonPath: () => { throw new Error('STOP_AFTER_CONFIG_WRITE') }
      },
      fileWatcher,
      overlay: { create() {}, close() {} }
    })
    manager.plan = {
      tabs: [{ tabId: 't1', tabName: 'Quad', columns: 24, items: [{ id: phase, x: 1, y: 2 }] }],
      itemCount: 1
    }
    manager.config = { templates: { stash_title: 's.png' }, matchThreshold: 0.85 }
    assert.throws(() => manager.spawnCurrentTab(), /STOP_AFTER_CONFIG_WRITE/)
    const writtenPath = path.join(tempDir, 'chaos_recipe_pick_config.json')
    assertJsonFileValid(writtenPath, (data) => {
      assert.equal(data.items[0].id, phase)
    })
  })

  // 6. combat.js (combat_potion_config.json + combat_loop_config.json + updateCombatAutomationTiming)
  await verifyColdAndDeleted('combat', async (fileWatcher, tempDir, phase) => {
    mockElectronState.ipcHandlers.clear()
    registerCombatHandlers(
      { detectPythonPath: () => 'python' },
      { getMainWindow: () => null },
      fileWatcher
    )
    const updatePotion = mockElectronState.ipcHandlers.get('combat-update-potion-config')
    const updateLoop = mockElectronState.ipcHandlers.get('combat-update-loop-config')
    assert.equal(typeof updatePotion, 'function')
    assert.equal(typeof updateLoop, 'function')

    const potionRes = await updatePotion({}, {
      autoPauseInSafeZone: true,
      potion: {
        health: { enabled: true, point: { x: phase === 'cold' ? 101 : 202, y: 900 }, keys: ['1'] },
        mana: { enabled: false, point: { x: 0, y: 0 }, keys: [] }
      }
    })
    assert.equal(potionRes.success, true)
    assertJsonFileValid(path.join(tempDir, 'combat_potion_config.json'), (data) => {
      assert.equal(data.potion.health.point.x, phase === 'cold' ? 101 : 202)
    })

    // 再删一次目录，专门验证 updateCombatAutomationTiming 内的 writeJsonAtomically 也能自动建目录
    fs.rmSync(tempDir, { recursive: true, force: true })
    assert.equal(fs.existsSync(tempDir), false)
    updateCombatAutomationTiming({ operationDelayMs: phase === 'cold' ? 90 : 120 })
    assertJsonFileValid(path.join(tempDir, 'combat_potion_config.json'), (data) => {
      assert.equal(data.operation_delay_ms, phase === 'cold' ? 90 : 120)
    })

    const loopRes = await updateLoop({}, {
      loop: { tickMs: 50, items: [{ id: phase, key: '3', intervalMs: 2500, enabled: true }] }
    })
    assert.equal(loopRes.success, true)
    assertJsonFileValid(path.join(tempDir, 'combat_loop_config.json'), (data) => {
      assert.equal(data.loop.items[0].id, phase)
    })
  })

  // 7. FaustusManager.writeConfig (faustus_repricing_<pid>.json)
  await verifyColdAndDeleted('faustus', async (fileWatcher, _tempDir, phase) => {
    const manager = new FaustusManager({ fileWatcher })
    const writtenPath = manager.writeConfig({ phase, ratio: 150 })
    assert.equal(path.basename(writtenPath), `faustus_repricing_${process.pid}.json`)
    assertJsonFileValid(writtenPath, (data) => {
      assert.deepEqual(data, { phase, ratio: 150 })
    })
  })

  // 8. stashTabs/service.js runStashTabSelector (stash_tab_selector_<mode>.json)
  await verifyColdAndDeleted('stash-tabs', async (fileWatcher, tempDir, phase) => {
    const prevPackaged = mockElectronState.isPackaged
    const prevResources = process.resourcesPath
    mockElectronState.isPackaged = true
    Object.defineProperty(process, 'resourcesPath', { value: path.join(root, 'missing-resources'), configurable: true })
    try {
      await assert.rejects(
        () => runStashTabSelector({
          python: { detectPythonPathWithModules: () => 'python' },
          fileWatcher,
          mode: 'detect',
          config: { phase, targetTab: 'Currency' }
        }),
        /仓库页识别脚本不存在/
      )
    } finally {
      mockElectronState.isPackaged = prevPackaged
      Object.defineProperty(process, 'resourcesPath', { value: prevResources, configurable: true })
    }
    const writtenPath = path.join(tempDir, 'stash_tab_selector_detect.json')
    assertJsonFileValid(writtenPath, (data) => {
      assert.deepEqual(data, { phase, targetTab: 'Currency' })
    })
  })
})

test('前端背包启动错误遥测准确归类文件 IO 与配置错误，不再误报为 process_exit', async (t) => {
  // 1) diagnostics 分类器验证
  assert.equal(classifyDiagnosticError({ code: 'ENOENT', message: 'ENOENT: no such file or directory' }, 'process_start_failed'), 'write_failed')
  assert.equal(classifyDiagnosticStage({ code: 'ENOENT' }, 'script_start'), 'persistence')
  assert.equal(classifyDiagnosticError({ message: "ENOENT: no such file or directory, open 'C:\\Temp\\exile-helper\\interface_detection_config.json'" }, 'process_start_failed'), 'write_failed')
  assert.equal(classifyDiagnosticError({ code: 'EACCES' }, 'process_start_failed'), 'permission_denied')
  assert.equal(classifyDiagnosticError({ failureCode: 'CONFIGURATION_MISSING' }, 'process_start_failed'), 'invalid_configuration')
  assert.equal(classifyDiagnosticStage({ failureCode: 'CONFIGURATION_MISSING' }, 'script_start'), 'configuration')
  assert.equal(classifyDiagnosticError({ failureCode: 'TEMPLATE_INVALID' }, 'process_start_failed'), 'template_match_failed')
  assert.equal(classifyDiagnosticError({}, 'process_start_failed'), 'process_start_failed')
  assert.equal(classifyDiagnosticStage({}, 'script_start'), 'startup')

  // 2) Pinia bag store setStopReason 真实调用验证
  const storage = new Map()
  const recordedEvents = []
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k)
  }
  const originalRecordDiagnosticEvent = electronApi.system.recordDiagnosticEvent
  electronApi.system.recordDiagnosticEvent = async (event) => {
    recordedEvents.push(event)
    return { recorded: true }
  }
  t.after(() => {
    electronApi.system.recordDiagnosticEvent = originalRecordDiagnosticEvent
  })

  const { useBagStore } = await import('../src/stores/bag.js')
  setActivePinia(createPinia())
  const bagStore = useBagStore()

  // 启动阶段 ENOENT 文件写入错误
  bagStore.setStopReason(
    "ENOENT: no such file or directory, open 'C:\\Users\\test\\AppData\\Local\\Temp\\exile-helper\\interface_detection_config.json'",
    { success: false, code: 'ENOENT', exitCode: null },
    { operation: 'script_start', fallbackReason: 'process_start_failed' }
  )
  // 启动阶段配置缺失
  bagStore.setStopReason(
    '请先配置背包标题模板',
    { success: false, failureCode: 'CONFIGURATION_MISSING', configurationIssueId: 'template.inventory-title' },
    { operation: 'script_start', fallbackReason: 'process_start_failed' }
  )
  // 启动阶段未知启动错误
  bagStore.setStopReason(
    '启动超时',
    { success: false },
    { operation: 'script_start', fallbackReason: 'process_start_failed' }
  )
  // 运行阶段真实子进程崩溃退出
  bagStore.setStopReason('检测进程异常退出', { exitCode: 1 })

  await new Promise(resolve => setImmediate(resolve))

  assert.equal(recordedEvents.length, 4)
  assert.deepEqual(recordedEvents[0], {
    area: 'bag',
    operation: 'script_start',
    outcome: 'failed',
    reasonCode: 'write_failed',
    stageCode: 'persistence',
    metadata: { errorCode: 'ENOENT' }
  })
  assert.deepEqual(recordedEvents[1], {
    area: 'bag',
    operation: 'script_start',
    outcome: 'failed',
    reasonCode: 'invalid_configuration',
    stageCode: 'configuration',
    metadata: { errorCode: 'CONFIGURATION_MISSING' }
  })
  assert.deepEqual(recordedEvents[2], {
    area: 'bag',
    operation: 'script_start',
    outcome: 'failed',
    reasonCode: 'process_start_failed',
    stageCode: 'startup'
  })
  assert.deepEqual(recordedEvents[3], {
    area: 'bag',
    operation: 'script_runtime',
    outcome: 'failed',
    reasonCode: 'process_exit',
    stageCode: 'runtime',
    metadata: { exitCode: 1 }
  })
})
