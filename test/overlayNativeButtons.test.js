import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { load } from 'cheerio'

const readSource = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), 'utf8')
const readBinary = (relativePath) => readFileSync(new URL(relativePath, import.meta.url))

function readPngDimensions(buffer) {
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', '文件应为有效 PNG')
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20)
  }
}

test('游戏原生风格独立浮窗按钮素材已裁切入库且三态像素严格对齐', () => {
  const wideAssets = [
    '../src/assets/images/overlay-buttons/poe-btn-wide-normal.png',
    '../src/assets/images/overlay-buttons/poe-btn-wide-hover.png',
    '../src/assets/images/overlay-buttons/poe-btn-wide-pressed.png'
  ]
  for (const rel of wideAssets) {
    assert.equal(existsSync(new URL(rel, import.meta.url)), true, `${rel} 应存在`)
    assert.deepEqual(readPngDimensions(readBinary(rel)), { width: 608, height: 112 }, '长按钮三态应裁切并统一缩放至 608×112 像素对齐')
  }

  const iconRel = '../src/assets/images/overlay-buttons/poe-btn-icon-normal.png'
  assert.equal(existsSync(new URL(iconRel, import.meta.url)), true, `${iconRel} 应存在`)
  assert.deepEqual(readPngDimensions(readBinary(iconRel)), { width: 128, height: 128 }, '方形图标按钮应为 128×128 正方形')
})

test('overlay-buttons.less 通过 border-image 三段切片实现端帽不拉伸、字号自适应与三态/禁用态样式', () => {
  const indexLess = readSource('../src/styles/index.less')
  const btnLess = readSource('../src/styles/overlay-buttons.less')

  assert.match(indexLess, /@import '\.\/overlay-buttons\.less';/)
  assert.match(btnLess, /--poe-btn-font-size:\s*var\(--overlay-font-size,\s*12px\);/)
  assert.match(btnLess, /--poe-btn-height:\s*calc\(var\(--poe-btn-font-size\)\s*\*\s*2\.5\);/)
  assert.match(btnLess, /--poe-btn-cap-width:\s*calc\(var\(--poe-btn-height\)\s*\*\s*0\.25\);/)
  assert.match(btnLess, /border-image-slice:\s*0 28 0 28 fill;/)
  assert.match(btnLess, /border-image-width:\s*0 var\(--poe-btn-cap-width\);/)
  assert.match(btnLess, /poe-btn-wide-normal\.png/)
  assert.match(btnLess, /poe-btn-wide-hover\.png/)
  assert.match(btnLess, /poe-btn-wide-pressed\.png/)
  assert.match(btnLess, /poe-btn-icon-normal\.png/)
  assert.match(btnLess, /filter:\s*saturate\(0\.2\)\s*brightness\(0\.62\)/)
  assert.match(btnLess, /\.poe-overlay-icon-btn[\s\S]*filter:\s*brightness\(1\.22\)/)
  assert.match(btnLess, /\.poe-overlay-icon-btn[\s\S]*filter:\s*brightness\(0\.76\)/)
})

test('仅独立悬浮按钮浮窗采用游戏原生风格，带面板浮窗与主窗口/设置页保持原样', () => {
  for (const rel of [
    '../src/domains/bag/BagStashOverlayView.vue',
    '../src/domains/shop/ChaosRecipeControlOverlayView.vue',
    '../src/domains/sanctum/SanctumControlOverlayView.vue'
  ]) {
    assert.match(readSource(rel), /poe-overlay-btn/, `${rel} 应使用 .poe-overlay-btn`)
  }

  // 取件浮窗采用去灰盒双行分层布局（上行主操作 + 下行紧凑工具与状态）
  const chaosView = readSource('../src/domains/shop/ChaosRecipeControlOverlayView.vue')
  assert.match(chaosView, /class="control-stack"/)
  assert.match(chaosView, /class="button-row"/)
  assert.match(chaosView, /class="utility-row"/)
  assert.match(chaosView, /class="utility-buttons"/)
  assert.match(chaosView, /\.control-shell\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;[^}]*box-shadow:\s*none;/s)

  // 带面板浮窗与主窗口/设置页保持原样，不混入 .poe-overlay-btn
  for (const rel of [
    '../src/domains/priceCheck/PriceCheckOverlayView.vue',
    '../src/domains/overlay/components/OverlayContent.vue',
    '../src/domains/overlay/components/OverlayMapStats.vue',
    '../src/domains/overlay/components/OverlayFailureBanner.vue',
    '../src/domains/settings/CoordinatePickerView.vue',
    '../src/domains/settings/panels/OverlaySettingsPanel.vue',
    '../src/domains/settings/panels/GeneralSettingsPanel.vue',
    '../src/domains/bag/BagView.vue',
    '../src/domains/shop/RecipeView.vue',
    '../src/components/Layout/MainLayout.vue'
  ]) {
    assert.doesNotMatch(readSource(rel), /poe-overlay-(?:icon-)?btn/, `${rel} 不应混入独立浮窗按钮样式`)
  }

  // 确认拖拽与点击防穿透契约保持不变
  const bagView = readSource('../src/domains/bag/BagStashOverlayView.vue')
  assert.match(bagView, /-webkit-app-region:\s*no-drag/)
  assert.match(bagView, /@pointerdown\.stop\.prevent="startStashFromPointer"/)
  assert.match(chaosView, /ResizeObserver\(reportContentSize\)/)
})

test('三处独立悬浮按钮浮窗 SSR 渲染验证类名与双行布局结构', async (t) => {
  const vite = await createServer({
    configFile: false,
    plugins: [vue()],
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent'
  })
  t.after(() => vite.close())

  const [
    { default: BagStashOverlayView },
    { default: SanctumControlOverlayView },
    { default: ChaosRecipeControlOverlayView }
  ] = await Promise.all([
    vite.ssrLoadModule('/src/domains/bag/BagStashOverlayView.vue'),
    vite.ssrLoadModule('/src/domains/sanctum/SanctumControlOverlayView.vue'),
    vite.ssrLoadModule('/src/domains/shop/ChaosRecipeControlOverlayView.vue')
  ])

  const bagHtml = load(await renderToString(createSSRApp(BagStashOverlayView)))
  assert.equal(bagHtml('button.poe-overlay-btn').length, 1)

  const sanctumHtml = load(await renderToString(createSSRApp(SanctumControlOverlayView)))
  assert.equal(sanctumHtml('button.poe-overlay-btn').length, 1)

  const chaosHtml = load(await renderToString(createSSRApp(ChaosRecipeControlOverlayView)))
  assert.equal(chaosHtml('.control-shell .control-stack .button-row').length, 1)
  assert.equal(chaosHtml('.control-shell .control-stack .utility-row .status-message').length, 1)
})
