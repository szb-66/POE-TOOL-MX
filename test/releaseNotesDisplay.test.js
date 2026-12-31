import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  buildReleaseNotesViewModel,
  formatReleaseDateShort,
  isPrereleaseVersionLabel,
  normalizeHtmlReleaseNotes,
  normalizeReleaseVersionLabel
} from '../src/utils/releaseNotesMarkdown.js'

const repoRoot = path.resolve(import.meta.dirname, '..')

function readRepo(relPath) {
  return readFileSync(path.join(repoRoot, relPath), 'utf8')
}

function nodesText(nodes = []) {
  return nodes.map(node => node.value || '').join('')
}

test('v2.13.1 与 v2.13.0 真实发布说明转为官网对齐的分类标签与层级要点，无原始 Markdown 符号泄露', () => {
  const v2131 = readRepo('docs/release-notes/v2.13.1.md')
  const vm1 = buildReleaseNotesViewModel(v2131, {
    version: '2.13.1',
    releaseDate: '2026-12-31T08:00:00.000Z'
  })

  assert.equal(vm1.version, 'v2.13.1')
  assert.equal(vm1.isPrerelease, false)
  assert.equal(vm1.releaseDate, '2026-12-31')
  assert.equal(vm1.items.length, 8)
  assert.deepEqual(
    vm1.items.slice(0, 3).map(item => [item.kind, item.kindLabel, item.details.length]),
    [
      ['improved', '优化', 2],
      ['improved', '优化', 1],
      ['improved', '优化', 2]
    ]
  )
  assert.equal(nodesText(vm1.items[0].title), '3.30 挑战攻略 · 国际服异界同步与腐化命运卡优选')
  assert.equal(vm1.items[0].body.length, 0)
  assert.ok(vm1.items[1].details[0].some(node => node.type === 'code' && node.value === 'poe.ninja'))
  assert.ok(vm1.items.slice(3).every(item => item.kind === 'fixed' && item.kindLabel === '修复'))

  const serialized1 = JSON.stringify(vm1)
  assert.equal(serialized1.includes('## '), false)
  assert.equal(serialized1.includes('**'), false)

  const v2130 = readRepo('docs/release-notes/v2.13.0.md')
  const vm0 = buildReleaseNotesViewModel(v2130, { version: 'v2.13.0' })
  assert.equal(vm0.version, 'v2.13.0')
  assert.ok(vm0.items.some(item => item.kind === 'added' && item.kindLabel === '新增'))
  assert.ok(vm0.items.some(item => item.kind === 'improved' && item.kindLabel === '优化'))
  assert.ok(vm0.items.some(item => item.kind === 'fixed' && item.kindLabel === '修复'))
})

test('旧版带 H1 标题、导语与 Emoji 分类标题的发布说明（v2.6.4 / v1.2.2）平滑兼容且不丢内容', () => {
  const v264 = readRepo('docs/release-notes/v2.6.4.md')
  const vm264 = buildReleaseNotesViewModel(v264, { version: '2.6.4' })

  assert.match(nodesText(vm264.summary), /统一国服自动价格库与全自动 D:C 汇率体系/)
  assert.equal(vm264.items.length, 10)
  assert.deepEqual(
    vm264.items.map(item => item.kind),
    ['added', 'added', 'added', 'fixed', 'fixed', 'fixed', 'improved', 'improved', 'improved', 'improved']
  )
  assert.equal(nodesText(vm264.items[0].title), '接入统一国服价格库')
  assert.match(nodesText(vm264.items[0].body), /打通查价/)

  const v122 = readRepo('docs/release-notes/v1.2.2.md')
  const vm122 = buildReleaseNotesViewModel(v122, { version: '1.2.2' })
  assert.equal(vm122.items.length, 12)
  assert.ok(vm122.items.some(item => item.kind === 'added'))
  assert.ok(vm122.items.some(item => item.kind === 'improved'))
  assert.ok(vm122.items.some(item => item.kind === 'hardened'))
})

test('支持官网风格简洁要点（v2.13.2 前置标签写法）与 Beta 预发布标识', () => {
  const conciseNotes = [
    '# v2.13.2-beta.1',
    '精简官网版本记录并统一客户端更新弹窗样式。',
    '',
    '- [新增] 支持在更新弹窗中按「新增 / 优化 / 修复」标签清晰展示变更要点。',
    '- 【优化】 优化长更新日志的弹窗高度与滚屏阅读体验。',
    '- 修复：修复部分旧版 HTML 发布说明标签残留问题。',
    '- [加固] 严格过滤危险协议链接，仅放行 HTTP(S) 外链。'
  ].join('\n')

  const vm = buildReleaseNotesViewModel(conciseNotes, {
    version: '2.13.2-beta.1',
    releaseDate: '2026-12-31'
  })

  assert.equal(vm.version, 'v2.13.2-beta.1')
  assert.equal(vm.isPrerelease, true)
  assert.equal(vm.releaseDate, '2026-12-31')
  assert.equal(nodesText(vm.summary), '精简官网版本记录并统一客户端更新弹窗样式。')
  assert.deepEqual(
    vm.items.map(item => [item.kind, item.kindLabel]),
    [
      ['added', '新增'],
      ['improved', '优化'],
      ['fixed', '修复'],
      ['hardened', '加固']
    ]
  )
  assert.equal(nodesText(vm.items[0].body), '支持在更新弹窗中按「新增 / 优化 / 修复」标签清晰展示变更要点。')
  assert.equal(nodesText(vm.items[1].body), '优化长更新日志的弹窗高度与滚屏阅读体验。')
  assert.equal(nodesText(vm.items[2].body), '修复部分旧版 HTML 发布说明标签残留问题。')
})

test('GitHub / CNB HTML 格式 releaseNotes 安全还原结构，嵌套列表不丢项且拦截危险标签/链接', () => {
  const htmlNotes = [
    '<h2>新增功能</h2>',
    '<ul>',
    '  <li><p><strong>查价优化</strong>：兼容 <code>v2.13.2</code></p>',
    '    <ul>',
    '      <li>子要点 A &amp; B</li>',
    '      <li>查看 <a href="https://github.com/szb-66/POE-TOOL-MX/releases">完整日志</a></li>',
    '    </ul>',
    '  </li>',
    '</ul>',
    '<h2>问题修复</h2>',
    '<ul>',
    '  <li>修复 <a href="javascript:alert(1)">危险外链</a> <script>alert(1)</script> 问题</li>',
    '</ul>'
  ].join('\n')

  const normalized = normalizeHtmlReleaseNotes(htmlNotes)
  assert.equal(normalized.includes('<script>'), false)
  assert.equal(normalized.includes('javascript:'), false)

  const vm = buildReleaseNotesViewModel(htmlNotes, { version: '2.13.2' })
  assert.equal(vm.items.length, 2)
  assert.equal(vm.items[0].kind, 'added')
  assert.equal(nodesText(vm.items[0].title), '查价优化')
  assert.equal(vm.items[0].details.length, 2)
  assert.equal(nodesText(vm.items[0].details[0]), '子要点 A & B')
  const safeLink = vm.items[0].details[1].find(node => node.type === 'link')
  assert.ok(safeLink)
  assert.equal(safeLink.href, 'https://github.com/szb-66/POE-TOOL-MX/releases')

  assert.equal(vm.items[1].kind, 'fixed')
  assert.equal(vm.items[1].body.some(node => node.type === 'link'), false)
  assert.match(nodesText(vm.items[1].body), /修复 危险外链 问题/)
})

test('纯文本、空值、畸形 Markdown 与日期/版本格式化边界安全回退', () => {
  const emptyHint = buildReleaseNotesViewModel('本版本暂无更新说明', { version: '2.13.2' })
  assert.equal(emptyHint.items.length, 0)
  assert.equal(emptyHint.paragraphs.length, 1)
  assert.equal(nodesText(emptyHint.paragraphs[0]), '本版本暂无更新说明')

  const multiPara = buildReleaseNotesViewModel('修复 A\n\n改进 B')
  assert.equal(multiPara.items.length, 0)
  assert.equal(multiPara.paragraphs.length, 2)
  assert.equal(nodesText(multiPara.paragraphs[0]), '修复 A')
  assert.equal(nodesText(multiPara.paragraphs[1]), '改进 B')

  const blank = buildReleaseNotesViewModel('   ')
  assert.deepEqual(blank.items, [])
  assert.deepEqual(blank.paragraphs, [])

  assert.equal(normalizeReleaseVersionLabel('2.13.2'), 'v2.13.2')
  assert.equal(normalizeReleaseVersionLabel('V2.13.2'), 'v2.13.2')
  assert.equal(normalizeReleaseVersionLabel(''), '')
  assert.equal(isPrereleaseVersionLabel('2.13.2-beta.1'), true)
  assert.equal(isPrereleaseVersionLabel('2.13.2'), false)
  assert.equal(formatReleaseDateShort('2026-12-31'), '2026-12-31')
  assert.equal(formatReleaseDateShort('2026-12'), '2026-12')
  assert.equal(formatReleaseDateShort('2026-12-31T08:00:00.000Z'), '2026-12-31')
  assert.equal(formatReleaseDateShort(''), '')
})

test('客户端更新展示组件与三处接入点对齐官网简洁风格且遵守安全渲染约束', () => {
  const component = readRepo('src/components/common/ReleaseNotesContent.vue')
  const titleBar = readRepo('src/components/Layout/TitleBar.vue')
  const runtime = readRepo('src/startup/mainRuntime.js')
  const settingsPanel = readRepo('src/domains/settings/panels/SystemSettingsPanel.vue')
  const elementOverride = readRepo('src/styles/element-override.less')

  assert.match(component, /buildReleaseNotesViewModel/)
  assert.match(component, /release-notes-meta/)
  assert.match(component, /release-notes-version/)
  assert.match(component, /release-notes-kind--added/)
  assert.match(component, /release-notes-kind--improved/)
  assert.match(component, /release-notes-kind--fixed/)
  assert.doesNotMatch(`${component}\n${titleBar}\n${runtime}\n${settingsPanel}`, /v-html=|innerHTML/)

  assert.match(titleBar, /customClass:\s*'application-update-dialog'/)
  assert.match(titleBar, /version:\s*update\.availableVersion/)
  assert.match(titleBar, /releaseDate:\s*update\.releaseDate/)
  assert.match(runtime, /version:\s*targetVersion/)
  assert.match(elementOverride, /\.application-update-dialog,\s*\n\.installed-update-dialog/)
})
