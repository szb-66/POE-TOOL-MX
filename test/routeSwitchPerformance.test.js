import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  FEATURE_VIEW_COMPONENT_NAMES,
  MAIN_VIEW_KEEP_ALIVE_MAX,
  resolveExcludedKeepAliveNames
} from '../src/router/keepAlive.js'

const source = relativePath => readFileSync(new URL(relativePath, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('KeepAlive 排除列表只包含已禁用功能模块的页面组件名', () => {
  assert.ok(MAIN_VIEW_KEEP_ALIVE_MAX >= 15)
  assert.deepEqual(resolveExcludedKeepAliveNames([]), [])
  assert.deepEqual(
    resolveExcludedKeepAliveNames(['faustus', 'sanctum', 'puzzle', 'unknown-feature']),
    [FEATURE_VIEW_COMPONENT_NAMES.faustus, FEATURE_VIEW_COMPONENT_NAMES.sanctum]
  )
})

test('App.vue 主布局路由启用受控 KeepAlive 并按 path 作为 key 避免 query 变更触发重建', () => {
  const app = source('../src/App.vue')
  assert.match(app, /<KeepAlive\s+:max="MAIN_VIEW_KEEP_ALIVE_MAX"\s+:exclude="excludedKeepAliveNames">/)
  assert.match(app, /<component\s+:is="Component"\s+:key="currentRoute\.path"\s*\/>/)
})

test('SettingsView 按需懒挂载已访问页签并异步加载非默认面板', () => {
  const settings = source('../src/domains/settings/SettingsView.vue')
  assert.match(settings, /const visitedTabs = reactive\(new Set\(\[activeTab\.value\]\)\)/)
  assert.match(settings, /v-if="visitedTabs\.has\('overlay'\)"/)
  assert.match(settings, /v-if="visitedTabs\.has\('feedback'\)"/)
  assert.match(settings, /const OverlaySettingsPanel = defineAsyncComponent\(/)
  assert.match(settings, /if \(route\.path !== '\/settings'\) return/)
})

test('多页签重型页面启用 lazy 懒渲染且正则页异步拆包避免首屏同步编译词缀', () => {
  const sanctum = source('../src/domains/sanctum/SanctumView.vue')
  const bag = source('../src/domains/bag/BagView.vue')
  const regex = source('../src/domains/regex/RegexView.vue')
  const regexStore = source('../src/domains/regex/regexPresetStore.js')
  const dashboardRoute = source('../src/domains/dashboard/DashboardRouteView.vue')

  assert.match(sanctum, /v-else-if="tab === 'strategy'"/)
  assert.match(sanctum, /<SanctumRecognitionCalibration v-else/)
  assert.match(bag, /<template v-if="activeTab === 'inbound'">[\s\S]*<template v-else>/)
  assert.match(regex, /const MapRegexPanel = defineAsyncComponent\(/)
  assert.match(regexStore, /from '\.\/mapRegexConfig\.js'/)
  assert.match(regexStore, /from '\.\/beastRegexConfig\.js'/)
  assert.doesNotMatch(regexStore, /from '\.\/(mapRegex|beastRegex)\.js'/)
  assert.match(dashboardRoute, /let cachedDashboardComponent = null/)
})
