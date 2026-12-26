import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createPinia } from 'pinia'
import { load } from 'cheerio'
import {
  PRICE_CURRENCY_ICON_ASSET_COUNT,
  PRICE_CURRENCY_ICON_URLS,
  formatPriceAmount,
  resolvePriceCurrencyDefaultLabel,
  resolvePriceCurrencyIcon,
  resolvePriceDisplay
} from '../src/domains/priceCheck/priceCurrencyIcons.js'

test('通货图标注册表复用仓库全部本地 PNG 资产且每个文件均为有效 PNG', () => {
  assert.ok(PRICE_CURRENCY_ICON_ASSET_COUNT >= 200, `应覆盖项目现有全部通货与材料 PNG，当前为 ${PRICE_CURRENCY_ICON_ASSET_COUNT}`)
  assert.equal(PRICE_CURRENCY_ICON_URLS.length, PRICE_CURRENCY_ICON_ASSET_COUNT)

  for (const url of PRICE_CURRENCY_ICON_URLS) {
    assert.doesNotMatch(url, /^data:image\/svg\+xml/, `不应使用文字 SVG 占位徽章作为真实通货图标: ${url}`)
    const filePath = fileURLToPath(url)
    assert.equal(existsSync(filePath), true, `图标文件不存在: ${filePath}`)
    const header = readFileSync(filePath).subarray(0, 8).toString('hex')
    assert.equal(header, '89504e470d0a1a0a', `应为有效 PNG 文件: ${filePath}`)
  }
})

test('常见官方市集通货 ID、别名与中英文名称均可准确映射到对应图标且不误匹配碎片', () => {
  const expectedMappedIds = [
    ['chaos', 'chaos.png'],
    ['c', 'chaos.png'],
    ['divine', 'divine-orb.png'],
    ['div', 'divine-orb.png'],
    ['exalted', 'exalted.png'],
    ['alch', 'alchemy.png'],
    ['chrome', 'chromic.png'],
    ['chrom', 'chromic.png'],
    ['fuse', 'fusing.png'],
    ['fusing', 'fusing.png'],
    ['alt', 'alteration.png'],
    ['jew', 'jewellers.png'],
    ['jewellers', 'jewellers.png'],
    ['scour', 'scouring.png'],
    ['regret', 'orb-of-regret.png'],
    ['vaal', 'vaal.png'],
    ['chisel', 'cartographers-chisel.png'],
    ['annul', 'orb-of-annulment.png'],
    ['mirror', 'mirror-of-kalandra.png'],
    ['chance', 'orb-of-chance.png'],
    ['blessed', 'blessed-orb.png'],
    ['gcp', 'gemcutters-prism.png'],
    ['regal', 'regal.png'],
    ['transmute', 'transmutation.png'],
    ['aug', 'augmentation.png'],
    ['ancient-orb', 'ancient-orb.png'],
    ['fracturing-orb', 'fracturing-orb.png'],
    ['hinekora', 'hinekoras-lock.png'],
    ['hinekoras-lock', 'hinekoras-lock.png'],
    ['wisdom', 'wisdom.png'],
    ['scrap', 'armourers-scrap.png'],
    ['whetstone', 'blacksmiths-whetstone.png'],
    ['bauble', 'glassblowers-bauble.png'],
    ['sacred-orb', 'sacred-orb.png'],
    ['orb-of-binding', 'binding.png'],
    ['orb-of-horizons', 'orb-of-horizons.png'],
    ['orb-of-unmaking', 'orb-of-unmaking.png'],
    ['instilling-orb', 'instilling-orb.png'],
    ['enkindling-orb', 'enkindling-orb.png'],
    ['stacked-deck', 'stacked-deck.png'],
    ['veiled-chaos-orb', 'veiled-chaos-orb.png'],
    ['veiled-exalted-orb', 'veiled-exalted-orb.png'],
    ['mavens-orb', 'orb-of-dominance.png'],
    ['awakeners-orb', 'awakeners-orb.png'],
    ['tainted-orb-of-fusing', 'tainted-orb-of-fusing.png'],
    ['prismatic-catalyst', 'prismatic-catalyst.png'],
    ['wild-lifeforce', 'wild-crystallised-lifeforce.png'],
    ['sandswept-lifeforce', 'crystallised-rancour.png'],
    ['crystallised-rancour', 'crystallised-rancour.png'],
    ['deafening-essence-of-greed', 'deafening-essence-of-greed.png'],
    ['pristine-fossil', 'pristine-fossil.png']
  ]

  for (const [id, expectedFile] of expectedMappedIds) {
    const src = resolvePriceCurrencyIcon(id)
    assert.ok(src.endsWith(`/${expectedFile}`), `${id} 应映射到 ${expectedFile}，实际得到 ${src}`)
  }

  // 中英文及繁简别名通过 currencyLabel 兜底也能命中
  assert.ok(resolvePriceCurrencyIcon('', '幻色石').endsWith('/chromic.png'))
  assert.ok(resolvePriceCurrencyIcon('', 'Chromatic Orb').endsWith('/chromic.png'))
  assert.ok(resolvePriceCurrencyIcon('', '链接石').endsWith('/fusing.png'))
  assert.ok(resolvePriceCurrencyIcon('', '鏈結石').endsWith('/fusing.png'))
  assert.ok(resolvePriceCurrencyIcon('', '辛格拉之发').endsWith('/hinekoras-lock.png'))
  assert.ok(resolvePriceCurrencyIcon('', "Hinekora's Lock").endsWith('/hinekoras-lock.png'))
  assert.ok(resolvePriceCurrencyIcon('', '破裂石').endsWith('/fracturing-orb.png'))
  assert.ok(resolvePriceCurrencyIcon('', '無效石').endsWith('/orb-of-annulment.png'))
  assert.ok(resolvePriceCurrencyIcon('', '憎恨结晶').endsWith('/crystallised-rancour.png'))
  assert.ok(resolvePriceCurrencyIcon('', '结晶怨恨').endsWith('/crystallised-rancour.png'))
  assert.equal(resolvePriceCurrencyDefaultLabel('chrome'), '幻色石')
  assert.equal(resolvePriceCurrencyDefaultLabel('divine'), '神圣石')

  // 无本地图标的碎片与未知通货绝不误匹配
  assert.equal(resolvePriceCurrencyIcon('mirror-shard', '卡兰德的魔镜碎片'), '')
  assert.equal(resolvePriceCurrencyIcon('chaos-shard', '混沌石碎片'), '')
  assert.equal(resolvePriceCurrencyIcon('unknown-ancient-token', '失落古币'), '')
})

test('resolvePriceDisplay 正确处理小数、图片失败降级、未知通货与未标价边界', () => {
  assert.equal(formatPriceAmount(2), '2')
  assert.equal(formatPriceAmount(1.5), '1.5')
  assert.equal(formatPriceAmount(null), '')
  assert.equal(formatPriceAmount(0), '')

  // 正常命中图标
  const chrome = resolvePriceDisplay({
    amount: 2,
    currency: 'chrome',
    currencyLabel: '幻色石',
    resolvedLabel: '幻色石'
  })
  assert.equal(chrome.hasIcon, true)
  assert.equal(chrome.amountText, '2')
  assert.equal(chrome.currencyName, '幻色石')
  assert.equal(chrome.title, '2 幻色石')
  assert.ok(chrome.iconSrc.endsWith('/chromic.png'))

  // 图片触发 error 加载失败后动态回退纯文本
  const failed = new Set([chrome.iconSrc])
  const chromeFallback = resolvePriceDisplay({
    amount: 2,
    currency: 'chrome',
    currencyLabel: '幻色石',
    resolvedLabel: '幻色石',
    failedIconSrcs: failed
  })
  assert.equal(chromeFallback.hasIcon, false)
  assert.equal(chromeFallback.iconSrc, '')
  assert.equal(chromeFallback.fallbackText, '2 幻色石')
  assert.equal(chromeFallback.title, '2 幻色石')

  // 未知通货回退纯文本
  const unknown = resolvePriceDisplay({
    amount: 3,
    currency: 'mirror-shard',
    currencyLabel: '卡兰德的魔镜碎片',
    resolvedLabel: '卡兰德的魔镜碎片'
  })
  assert.equal(unknown.hasIcon, false)
  assert.equal(unknown.fallbackText, '3 卡兰德的魔镜碎片')
  assert.equal(unknown.title, '3 卡兰德的魔镜碎片')

  // 未标价边界：绝不输出图标或乘号
  const unpriced = resolvePriceDisplay({ amount: null, currency: '', currencyLabel: '' })
  assert.equal(unpriced.hasIcon, false)
  assert.equal(unpriced.fallbackText, '—')
  assert.equal(unpriced.title, '未标价')

  const unpricedWithCurrency = resolvePriceDisplay({ amount: 0, currency: 'chaos', currencyLabel: '混沌石' })
  assert.equal(unpricedWithCurrency.hasIcon, false)
  assert.equal(unpricedWithCurrency.fallbackText, '— 混沌石')
})

test('查价浮窗挂单价格列渲染为「数量 × 通货图标」，保留中英文悬停提示并优雅处理未知通货与未标价', async (t) => {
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
  const { default: PriceCheckOverlayView } = await vite.ssrLoadModule('/src/domains/priceCheck/PriceCheckOverlayView.vue')

  const renderOverlay = async (previewState) => {
    const app = createSSRApp(PriceCheckOverlayView, {
      previewMode: true,
      previewState: {
        status: 'ready',
        league: 'Standard',
        dcRate: { value: 160, source: 'cn-price-db' },
        model: {
          item: { rarity: '稀有', category: '胸甲', name: '测试胸甲', baseType: '星芒战铠' },
          identity: { name: '', type: '星芒战铠', category: 'armour.chest', categoryLabel: '胸甲', nameEnabled: true },
          stateFilters: {},
          properties: [],
          stats: []
        },
        ...previewState
      }
    }).use(createPinia())
    for (const name of ['el-icon', 'el-select', 'el-option', 'el-input-number']) {
      app.component(name, { render() { return h('div', this.$slots.default?.()) } })
    }
    return load(await renderToString(app))
  }

  // 1. 中文挂单：包含常见通货、无图标未知通货、未标价边界
  const $cn = await renderOverlay({
    result: {
      queryId: 'q-cn',
      total: 5,
      listings: [
        { id: 'l-chrome', amount: 2, currency: 'chrome', currencyLabel: '幻色石', itemLevel: 84, online: true, instantBuyout: true, seller: 'SellerA', indexed: new Date().toISOString() },
        { id: 'l-div', amount: 1.5, currency: 'divine', currencyLabel: '神圣石', itemLevel: 86, online: true, seller: 'SellerB', indexed: new Date().toISOString() },
        { id: 'l-fuse', amount: 20, currency: 'fuse', currencyLabel: '链接石', itemLevel: 82, online: true, seller: 'SellerC', indexed: new Date().toISOString() },
        { id: 'l-unknown', amount: 4, currency: 'mirror-shard', currencyLabel: '卡兰德的魔镜碎片', itemLevel: 85, online: true, seller: 'SellerD', indexed: new Date().toISOString() },
        { id: 'l-unpriced', amount: null, currency: '', currencyLabel: '', itemLevel: 80, online: true, seller: 'SellerE', indexed: new Date().toISOString() }
      ],
      distribution: { target: 100, fetched: 5, usable: 4, complete: true, groups: [] }
    }
  })

  const prices = $cn('.listing-price')
  assert.equal(prices.length, 5)

  // 2 幻色石 -> 2 × [chromic.png] + 悬停 title / aria-label / alt
  assert.equal(prices.eq(0).hasClass('listing-price--icon'), true)
  assert.equal(prices.eq(0).attr('title'), '2 幻色石')
  assert.equal(prices.eq(0).attr('aria-label'), '2 幻色石')
  assert.equal(prices.eq(0).find('.listing-price-amount').text().trim(), '2')
  assert.equal(prices.eq(0).find('.listing-price-times').text().trim(), '×')
  assert.equal(prices.eq(0).find('img.listing-currency-icon').attr('alt'), '幻色石')
  assert.equal(prices.eq(0).find('img.listing-currency-icon').attr('title'), '2 幻色石')
  assert.match(prices.eq(0).find('img.listing-currency-icon').attr('src') || '', /chromic\.png/)

  // 1.5 神圣石
  assert.equal(prices.eq(1).find('.listing-price-amount').text().trim(), '1.5')
  assert.equal(prices.eq(1).attr('title'), '1.5 神圣石')
  assert.match(prices.eq(1).find('img.listing-currency-icon').attr('src') || '', /divine-orb\.png/)

  // 20 链接石 (fuse 别名)
  assert.equal(prices.eq(2).find('.listing-price-amount').text().trim(), '20')
  assert.equal(prices.eq(2).attr('title'), '20 链接石')
  assert.match(prices.eq(2).find('img.listing-currency-icon').attr('src') || '', /fusing\.png/)

  // 无图标通货回退为纯文本（无 img、无 ×）
  assert.equal(prices.eq(3).hasClass('listing-price--icon'), false)
  assert.equal(prices.eq(3).find('img').length, 0)
  assert.equal(prices.eq(3).find('.listing-price-times').length, 0)
  assert.equal(prices.eq(3).text().trim(), '4 卡兰德的魔镜碎片')
  assert.equal(prices.eq(3).attr('title'), '4 卡兰德的魔镜碎片')

  // 未标价边界（无 img、无 ×）
  assert.equal(prices.eq(4).hasClass('listing-price--icon'), false)
  assert.equal(prices.eq(4).find('img').length, 0)
  assert.equal(prices.eq(4).find('.listing-price-times').length, 0)
  assert.equal(prices.eq(4).text().trim(), '—')
  assert.equal(prices.eq(4).attr('title'), '未标价')

  // 2. 国际服英文挂单：title / alt 保持英文全名
  const $en = await renderOverlay({
    model: {
      item: { rarity: 'Rare', category: 'Body Armours', name: 'Test', baseType: 'Astral Plate' },
      identity: { name: '', type: 'Astral Plate', category: 'armour.chest', categoryLabel: 'Body Armours', nameEnabled: true },
      presentation: { language: 'en', texts: {} },
      stateFilters: {},
      properties: [],
      stats: []
    },
    result: {
      queryId: 'q-en',
      total: 1,
      listings: [
        { id: 'l-en-chrome', amount: 2, currency: 'chrome', currencyLabel: 'Chromatic Orb', itemLevel: 84, online: true, seller: 'ExileEn', indexed: new Date().toISOString() }
      ],
      distribution: { target: 100, fetched: 1, usable: 1, complete: true, groups: [] }
    }
  })

  const enPrice = $en('.listing-price').eq(0)
  assert.equal(enPrice.hasClass('listing-price--icon'), true)
  assert.equal(enPrice.attr('title'), '2 Chromatic Orb')
  assert.equal(enPrice.find('img.listing-currency-icon').attr('alt'), 'Chromatic Orb')
  assert.equal(enPrice.find('img.listing-currency-icon').attr('title'), '2 Chromatic Orb')

  // 3. 确认模板绑定了图片加载失败动态回退处理
  const viewSource = readFileSync(new URL('../src/domains/priceCheck/PriceCheckOverlayView.vue', import.meta.url), 'utf8')
  assert.match(viewSource, /@error="handleCurrencyIconError\(/)
  assert.match(viewSource, /failedCurrencyIconSrcs/)
})

test('查价浮窗数字输入框具备舒适左右内边距且网格列宽可完整容纳 4 位数字与占位文字', () => {
  const viewSource = readFileSync(new URL('../src/domains/priceCheck/PriceCheckOverlayView.vue', import.meta.url), 'utf8')

  // 不再出现过窄的 2px 内边距覆盖
  assert.doesNotMatch(viewSource, /\.overlay-shell\s+\.number\s+:deep\(\.el-input__wrapper\)\s*\{\s*padding-inline:\s*[0-3]px;/)
  assert.match(viewSource, /\.overlay-shell\s+:deep\(\.el-input__wrapper\)\s*\{\s*padding-inline:\s*[6-8]px;\s*\}/)
  assert.match(viewSource, /\.overlay-shell\s+\.number\s+:deep\(\.el-input__wrapper\)\s*\{\s*padding-inline:\s*[6-8]px;\s*\}/)

  // 属性行与词缀行数字列宽满足 4 位数字与占位词展示，且属性网格最小列宽保证 660px@100% 下 4 字属性名不折行
  assert.match(viewSource, /\.property-grid\s*\{\s*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*calc\(22\dpx \* var\(--overlay-font-scale\)\)\),\s*1fr\)\);/)
  assert.match(viewSource, /\.property-row\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(5\dpx,\s*4\.\dem\)\s+minmax\(5\dpx,\s*4\.\dem\);/)
  assert.match(viewSource, /\.property-row:has\(\.habit-pin-btn\)\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(4[89]px,\s*4\.\dem\)\s+minmax\(4[89]px,\s*4\.\dem\)\s+20px;/)
  assert.match(viewSource, /\.stat-row,\s*\.unknown\s*\{[^}]*repeat\(2,\s*minmax\(5\dpx,\s*4\.\dem\)\)/)
})

test('奇术之尘顶栏徽章与挂单详情底栏改用透明高清 PNG 图标展示且不渲染文字标签', async (t) => {
  const dustAssetPath = fileURLToPath(new URL('../src/domains/priceCheck/art/thaumaturgic-dust.png', import.meta.url))
  assert.equal(existsSync(dustAssetPath), true, '奇术之尘 PNG 图标应存在于 src/domains/priceCheck/art/thaumaturgic-dust.png')
  assert.equal(readFileSync(dustAssetPath).subarray(0, 8).toString('hex'), '89504e470d0a1a0a')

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
    { default: PriceCheckOverlayView },
    { default: ListingItemPreviewCard }
  ] = await Promise.all([
    vite.ssrLoadModule('/src/domains/priceCheck/PriceCheckOverlayView.vue'),
    vite.ssrLoadModule('/src/domains/priceCheck/ListingItemPreviewCard.vue')
  ])

  const renderOverlay = async (language) => {
    const app = createSSRApp(PriceCheckOverlayView, {
      previewMode: true,
      previewState: {
        status: 'ready',
        league: 'Standard',
        itemDust: {
          currentDust: 18890,
          q20Dust: 19740,
          itemLevel: 84,
          quality: 0,
          influencesCount: 0,
          corruptedImplicitsCount: 0
        },
        model: {
          item: { rarity: '传奇', category: '戒指', name: '赌神芬多', baseType: '金光戒指' },
          identity: { name: '赌神芬多', type: '金光戒指', category: 'accessory.ring', categoryLabel: '戒指', nameEnabled: true },
          presentation: { language, texts: {} },
          stateFilters: {},
          properties: [],
          stats: []
        },
        result: { queryId: 'q-dust', total: 0, listings: [], distribution: { target: 100, fetched: 0, usable: 0, complete: true, groups: [] } }
      }
    }).use(createPinia())
    for (const name of ['el-icon', 'el-select', 'el-option', 'el-input-number']) {
      app.component(name, { render() { return h('div', this.$slots.default?.()) } })
    }
    return load(await renderToString(app))
  }

  for (const [language, expectedAlt, expectedQ20] of [
    ['cn', '奇术之尘', '满品 19,740'],
    ['tw', '奇術魔塵', '滿品 19,740'],
    ['en', 'Thaumaturgic Dust', '20% Quality 19,740']
  ]) {
    const $overlay = await renderOverlay(language)
    const pill = $overlay('.dust-pill')
    assert.equal(pill.length, 1)
    assert.equal(pill.find('.dust-pill-label').length, 0)
    assert.doesNotMatch(pill.text(), /奇术之尘|奇術魔塵|Thaumaturgic Dust/)
    assert.match(pill.text(), /18,890/)
    assert.match(pill.text(), new RegExp(expectedQ20.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    const icon = pill.find('img.dust-icon')
    assert.equal(icon.length, 1)
    assert.match(icon.attr('src') || '', /thaumaturgic-dust\.png/)
    assert.equal(icon.attr('alt'), expectedAlt)
    assert.match(pill.attr('title') || '', new RegExp(`${expectedAlt}[：:]\\s*18,890`))
    assert.equal(pill.attr('aria-label'), pill.attr('title'))
    assert.equal(icon.attr('title'), pill.attr('title'))
  }

  const samplePreview = {
    rarity: 'unique',
    name: '赌神芬多',
    baseType: '金光戒指',
    typeLine: '金光戒指',
    identified: true,
    dust: {
      currentDust: 29015,
      q20Dust: 34818,
      dustPerChaos: 1934
    }
  }

  for (const [language, expectedAlt, expectedRatio, expectedQ20] of [
    ['cn', '奇术之尘', '1,934 尘/C', '20%品质 34,818'],
    ['tw', '奇術魔塵', '1,934 塵/C', '20%品質 34,818'],
    ['en', 'Thaumaturgic Dust', '1,934 / C', '20% Quality 34,818']
  ]) {
    const $card = load(await renderToString(createSSRApp(ListingItemPreviewCard, {
      preview: samplePreview,
      language,
      inline: true,
      pinned: true
    })))
    const footer = $card('.lpc-dust-footer')
    assert.equal(footer.length, 1)
    assert.equal(footer.find('.lpc-dust-label').length, 0)
    assert.doesNotMatch(footer.text(), /奇术之尘|奇術魔塵|Thaumaturgic Dust/)
    assert.match(footer.text(), /29,015/)
    assert.match(footer.text(), new RegExp(expectedRatio.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.match(footer.text(), new RegExp(expectedQ20.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    if (language === 'en') {
      assert.doesNotMatch(footer.text(), /[\u3400-\u9fff]/u)
      assert.doesNotMatch(footer.attr('title') || '', /[\u3400-\u9fff]/u)
    }
    const icon = footer.find('img.lpc-dust-icon')
    assert.equal(icon.length, 1)
    assert.match(icon.attr('src') || '', /thaumaturgic-dust\.png/)
    assert.equal(icon.attr('alt'), expectedAlt)
    assert.match(footer.attr('title') || '', new RegExp(`${expectedAlt}[：:]\\s*29,015`))
    assert.equal(footer.attr('aria-label'), footer.attr('title'))
    assert.equal(icon.attr('title'), footer.attr('title'))
  }
})

