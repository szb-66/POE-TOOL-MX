import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateReleaseFeedbackEndpoint } from '../scripts/release/checkVersion.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readText = (rel) => readFileSync(path.join(projectRoot, rel), 'utf8')

test('package.json 依赖与打包瘦身规则保持一致', () => {
  const pkg = JSON.parse(readText('package.json'))
  const manifest = JSON.parse(readText('scripts/runtime/manifest.json'))

  assert.equal(pkg.dependencies['opencc-js'], '^1.4.1')
  assert.equal(pkg.devDependencies['opencc-js'], undefined)
  assert.match(pkg.scripts['item-footprints:data'], /--game-version 3\.30\.0/)

  const files = pkg.build.files
  assert.ok(!files.includes('scripts/**/*'), 'files 不应打包 scripts/**/*')
  assert.ok(files.includes('!electron/native/**/*'), 'files 应排除 !electron/native/**/*')
  assert.ok(!files.includes('electron/assets/item-footprints.json'), '不应重复声明 item-footprints.json')
  assert.ok(!files.includes('src/utils/pythonScriptGenerator.js'), '不应包含已删除的 pythonScriptGenerator.js')

  const extraResourceTargets = new Set(
    pkg.build.extraResources.filter((r) => typeof r === 'object').map((r) => r.to)
  )
  for (const script of [
    'poe_runtime_common.py',
    'foreground_watcher.py',
    'combat_assist_template.py',
    'crafting_template.py',
    'map_rolling_template.py'
  ]) {
    assert.ok(extraResourceTargets.has(script), `extraResources 应包含 ${script}`)
  }
  for (const removed of [
    'puzzle_analyzer.py',
    'puzzle_auto_place.py',
    'chart_mods_probe.py',
    'puzzle_templates.json'
  ]) {
    assert.ok(!extraResourceTargets.has(removed), `extraResources 不应再包含已移除的过期赛季资源 ${removed}`)
  }
  for (const script of [
    'combat_assist_template.py',
    'crafting_template.py',
    'map_rolling_template.py'
  ]) {
    assert.ok(!files.includes(`src/assets/scripts/${script}`), `files 不应重复打包 ${script}`)
  }
  for (const shared of [
    'src/assets/scripts/interface_titles.py',
    'src/assets/scripts/foreground_watcher.py',
    'src/assets/scripts/poe_runtime_common.py'
  ]) {
    assert.ok(files.includes(shared) && pkg.build.asarUnpack.includes(shared), `sanctum 依赖 ${shared} 应在 asarUnpack 中`)
  }
  assert.ok(!files.includes('src/assets/scripts/chart_mods_probe.py'))
  assert.ok(!pkg.build.asarUnpack.includes('src/assets/scripts/chart_mods_probe.py'))

  assert.ok(manifest.requiredScripts.includes('src/assets/scripts/poe_runtime_common.py'))

  const helperResource = pkg.build.extraResources.find((r) => r.to === 'localization-helper')
  assert.ok(helperResource.filter.includes('!MarketLocalizationSelfTest.*'))
  assert.ok(helperResource.filter.includes('!*.xml'))
})

test('校准示例图保留 WebP，内置背景已移除', () => {
  const ex1 = path.join(projectRoot, 'src/assets/images/sanctum-calibration/example-1.webp')
  const ex2 = path.join(projectRoot, 'src/assets/images/sanctum-calibration/example-2.webp')
  const titleCalibrationDir = path.join(projectRoot, 'src/assets/images/title-calibration')
  const coreCalibrationExamples = [
    'stash-title-example.webp',
    'inventory-title-example.webp',
    'stash-grid-root-example.webp',
    'stash-grid-folder-example.webp',
    'inventory-grid-example.webp',
    'stash-tab-list-example.webp',
    'item-position-example.webp',
    'currency-point-example.webp',
    'essence-item-position-example.webp',
    'essence-position-example.webp',
    'junfeng-reward-title-example.webp',
    'junfeng-grid-example.webp',
    'faustus-grid-example.webp',
    'faustus-merchant-title-example.webp',
    'flask-bar-example.webp',
    'bestiary-bookmark-title-example.webp',
    'bestiary-click-point-example.webp',
    'orb-health-example.webp',
    'orb-mana-example.webp',
    'portal-center-example.webp',
    'harvest-workbench-example.webp'
  ]
  const bg = path.join(projectRoot, 'src/assets/images/遮罩背景.webp')

  assert.ok(existsSync(ex1) && existsSync(ex2) && !existsSync(bg))
  assert.ok(!existsSync(ex1.replace(/\.webp$/, '.png')))
  assert.ok(!existsSync(ex2.replace(/\.webp$/, '.png')))
  assert.ok(!existsSync(bg.replace(/\.webp$/, '.png')))

  const titleDirEntries = readdirSync(titleCalibrationDir).sort()
  assert.deepEqual(titleDirEntries, [...coreCalibrationExamples].sort(), 'title-calibration 目录应只包含 21 张核心中文实机 WebP 示例')

  let titleCalTotal = 0
  for (const name of coreCalibrationExamples) {
    const filePath = path.join(titleCalibrationDir, name)
    assert.ok(existsSync(filePath), `缺少中文实机示例图: ${name}`)
    assert.ok(!existsSync(filePath.replace(/\.webp$/, '.png')))
    assert.ok(!existsSync(filePath.replace(/\.webp$/, '.jpg')))
    titleCalTotal += statSync(filePath).size
  }

  const calTotal = statSync(ex1).size + statSync(ex2).size
  assert.ok(calTotal < 512 * 1024, `校准图总大小超标: ${calTotal}`)
  assert.ok(titleCalTotal < 600 * 1024, `21 张核心界面校准示例图总大小超标: ${titleCalTotal}`)

  const apiSrc = readText('src/api/electron.js')
  const fieldSrc = readText('src/components/configuration/TemplateCaptureConfigurationField.vue')
  const visualSrc = readText('src/components/configuration/CalibrationVisualExample.vue')
  const invGridSrc = readText('src/components/configuration/InventoryGridConfigurationField.vue')
  const stashGridSrc = readText('src/components/configuration/StashGridConfigurationField.vue')
  const thirdPartyNotices = readText('THIRD_PARTY_NOTICES.md')
  assert.match(apiSrc, /typeof window\.electronAPI\.titleCapture === 'function'/)
  assert.match(apiSrc, /captureRegionPreview/)
  assert.doesNotMatch(apiSrc, /autoCaptureBagTemplates/)
  assert.match(fieldSrc, /stash-title-example\.webp/)
  assert.match(fieldSrc, /inventory-title-example\.webp/)
  assert.match(fieldSrc, /legacyTitleCaptureHost/)
  assert.match(fieldSrc, /君锋镇异界冒险的地图物品收获面板/)
  for (const name of coreCalibrationExamples) {
    assert.ok(visualSrc.includes(name), `CalibrationVisualExample.vue 应引用 ${name}`)
  }
  assert.match(visualSrc, /calibration-lightbox-dialog/)
  assert.match(visualSrc, /append-to-body/)
  assert.match(visualSrc, /variant/)
  assert.doesNotMatch(visualSrc, /示例 · 放大/)
  assert.match(fieldSrc, /variant="thumb"/)
  assert.doesNotMatch(fieldSrc, /template-capture-field__region|el-input-number/)
  assert.match(invGridSrc, /variant="thumb"/)
  assert.match(stashGridSrc, /variant="thumb"/)
  assert.match(invGridSrc, /打开.*背包界面/)
  assert.match(invGridSrc, /resolveInventoryPreviewRegion/)
  assert.match(invGridSrc, /captureRegionPreview/)
  assert.match(invGridSrc, /画面网格预览/)
  assert.doesNotMatch(invGridSrc, /游戏内闪框预览/)
  assert.match(stashGridSrc, /stash-grid-root-example\.webp/)
  assert.match(stashGridSrc, /stash-grid-folder-example\.webp/)
  assert.match(stashGridSrc, /君锋镇异界冒险的地图物品收获面板/)
  assert.match(stashGridSrc, /captureRegionPreview/)
  assert.match(stashGridSrc, /画面网格预览/)
  assert.doesNotMatch(stashGridSrc, /游戏内闪框预览/)
  assert.doesNotMatch(thirdPartyNotices, /AffinitySetUp\.jpg|AsyncTrade_ListItem\.png|界面校准参考示例图/)
})

test('C#/C++ 原生源码与构建脚本缺陷已修复', () => {
  const programCs = readText('electron/native/localization-helper/Program.cs')
  assert.match(programCs, /FileShare\.ReadWrite/)
  assert.match(programCs, /ReadLogTail/)
  assert.doesNotMatch(programCs, /VersionFromLog\(File\.ReadAllText\(/)

  const marketHostCs = readText('electron/native/localization-helper/MarketHost.cs')
  assert.match(marketHostCs, /PathOfExile_x64Steam/)
  assert.match(marketHostCs, /ArrayPool<char>\.Shared/)
  assert.doesNotMatch(marketHostCs, /stackalloc char\[32768\]/)
  assert.doesNotMatch(marketHostCs, /GetExitCodeThread\(thread, out uint result\) \|\| result == 0/)

  const codecBridgeCpp = readText('electron/native/localization-helper/CodecBridge.cpp')
  assert.match(codecBridgeCpp, /input == nullptr/)
  assert.match(codecBridgeCpp, /output == nullptr/)
  assert.match(codecBridgeCpp, /catch\s*\(\.\.\.\)/)

  const buildHelperPs1 = readText('scripts/buildLocalizationHelper.ps1')
  assert.doesNotMatch(buildHelperPs1, /LICENSE\.md[\s\S]*ooz-LICENSE\.txt/)
  assert.match(buildHelperPs1, /oozChecksums/)
  assert.match(buildHelperPs1, /3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986/)
  assert.match(buildHelperPs1, /IsNullOrWhiteSpace\(\$visualStudioRaw\)/)
  assert.match(buildHelperPs1, /50c2d279b3806366f79e831acc1c03bc35bb6442/)
  assert.match(buildHelperPs1, /LibGGPK3-LICENSE\.txt/)
  assert.match(buildHelperPs1, /LibGGPK3 LibBundledGGPK3/)

  for (const proj of [
    'electron/native/localization-helper/LocalizationHelper.csproj',
    'electron/native/localization-helper/libs/LibBundle3.csproj',
    'electron/native/localization-helper/libs/LibGGPK3.csproj'
  ]) {
    const csproj = readText(proj)
    assert.match(csproj, /Version="\[1\.8\.0\]"/, `${proj} 应严格锁定 aianlinb.SystemExtensions [1.8.0]`)
    assert.doesNotMatch(csproj, /Microsoft\.SourceLink\.GitHub/, `${proj} 不得引入未锁定的 SourceLink 依赖`)
  }
  const notices = readText('THIRD_PARTY_NOTICES.md')
  assert.match(notices, /LibGGPK3 \/ LibBundledGGPK3/)
  assert.match(notices, /LibGGPK3-LICENSE\.txt/)

  const buildMarketPs1 = readText('scripts/buildMarketLocalization.ps1')
  assert.match(buildMarketPs1, /IsNullOrWhiteSpace\(\$visualStudioRaw\)/)
})

test('数据生成脚本与发布门禁满足健壮性要求', () => {
  const craftingGen = readText('scripts/generateCraftingData.js')
  assert.doesNotMatch(craftingGen, /C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh\.exe/)
  assert.match(craftingGen, /resolvePowerShellExecutable/)

  for (const script of [
    'scripts/runtime/prepare.js',
    'scripts/generateSkillGemData.js',
    'scripts/generateHeistAffixSuggestions.js'
  ]) {
    const content = readText(script)
    assert.match(content, /AbortSignal\.timeout\(/, `${script} 缺少 fetch 超时`)
    assert.match(content, /response\.ok/, `${script} 缺少 response.ok 校验`)
  }

  assert.throws(
    () => validateReleaseFeedbackEndpoint({ baseUrl: 'http://127.0.0.1:44317', strict: true, allowLoopback: false }),
    /正式发布禁止/
  )
  assert.throws(
    () => validateReleaseFeedbackEndpoint({ baseUrl: 'http://localhost:44317', strict: true, allowLoopback: false }),
    /正式发布禁止/
  )
  const ok = validateReleaseFeedbackEndpoint({ baseUrl: 'https://feedback.example.com', strict: true, allowLoopback: false })
  assert.equal(ok.productionReady, true)
  const dev = validateReleaseFeedbackEndpoint({ baseUrl: 'http://127.0.0.1:44317', strict: false, allowLoopback: false })
  assert.equal(dev.productionReady, false)
})

test('仓库脏文件已移除且忽略配置完整', () => {
  for (const dirty of ['cloudbase', 'vue-check.tmp.mjs']) {
    assert.ok(!existsSync(path.join(projectRoot, dirty)), `${dirty} 应已移除`)
  }
  assert.match(readText('.gitignore'), /^nm\/$/m)
  const viteConfig = readText('vite.config.js')
  assert.match(viteConfig, /'\*\*\/nm\/\*\*'/)
  assert.doesNotMatch(viteConfig, /cloudbase/)
})

test('electron 与 shared 对 src 与 scripts 零反向模块导入，且 package.json 无手工 src JS 白名单', () => {
  const pkg = JSON.parse(readText('package.json'))
  const staleSrcJs = pkg.build.files.filter((entry) => /^src\/(utils|domains|data)\//.test(entry))
  assert.deepEqual(staleSrcJs, [])

  const walkJs = (dir, out = []) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== 'native' && entry.name !== 'assets') walkJs(full, out)
      } else if (/\.(js|mjs|cjs)$/.test(entry.name)) {
        out.push(full)
      }
    }
    return out
  }

  const violations = []
  for (const rootDir of ['electron', 'shared']) {
    for (const file of walkJs(path.join(projectRoot, rootDir))) {
      const text = readFileSync(file, 'utf8')
      const matches = text.matchAll(/(?:from|import)\s*\(?\s*['"][^'"]*(?:\.\.\/)+(?:src|scripts)\/[^'"]*['"]/g)
      for (const m of matches) {
        violations.push(`${path.relative(projectRoot, file)}: ${m[0]}`)
      }
    }
  }
  assert.deepEqual(violations, [])
})
